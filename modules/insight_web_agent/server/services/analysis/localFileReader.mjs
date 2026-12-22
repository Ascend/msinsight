/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import { isUtf8 } from "node:buffer";
import { constants } from "node:fs";
import { open, lstat, realpath } from "node:fs/promises";
import { inspectPath, fileIdentity, sameFileNode, pathKey } from "./analysisPaths.mjs";
import { performance } from "node:perf_hooks";
import { DEFAULT_MAX_RESPONSE_BYTES } from "./sqliteSqlGuard.mjs";

const CHUNK = 16 * 1024;
const MAX_BINARY_SLICE = Math.floor((DEFAULT_MAX_RESPONSE_BYTES - 1024) / 4) * 3;
const MAX_SCAN_BYTES = 8 * 1024 * 1024;
const SCAN_MS = 1000;
const TLV_HEADER = 12;
const SOURCE_PATH_BYTES = 4096;
const KNOWN_TYPES = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 13, 14, 15]);

// Only reuse boundaries parsed by this reader for the same file revision. A
// cache miss (including an append) costs a rescan, never a failed authorization.
const checkpoints = new Map();
function resumeScan(key, target, byOffset) {
    let cursor = { pos: 0, index: 0 };
    for (const point of checkpoints.values()) {
        if (point.key !== key || (byOffset ? point.pos : point.index) > target) continue;
        if (point.pos > cursor.pos) cursor = point;
    }
    return cursor;
}

function remember(key, { pos, index }) {
    const id = key + ":" + pos;
    checkpoints.delete(id);
    checkpoints.set(id, { key, pos, index });
    if (checkpoints.size > 256) checkpoints.delete(checkpoints.keys().next().value);
}


const fail = (code, reason, offset) => {
    throw Object.assign(new Error(`Local file read failed: ${reason}`), {
        code, reason, ...(offset === undefined ? {} : { offset }),
    });
};
const jsonBytes = (value) => Buffer.byteLength(JSON.stringify(value), "utf8");
const integer = (value, min = 0) => Number.isSafeInteger(value) && value >= min;


const textBytes = async (read, size, start, limit, meta = { mode: "text", offsetUnit: "byte" }) => {
    if (start > size) fail("OUT_OF_RANGE", "offset_after_eof", start);
    const raw = await read(start, Math.min(size - start, limit + 4));
    if (start > 0 && raw.length && (raw[0] & 0xc0) === 0x80) {
        fail("OUT_OF_RANGE", "offset_inside_utf8_character", start);
    }
    for (let length = Math.min(limit, raw.length); length > 0;) {
        while (length < raw.length && length > 0 && (raw[length] & 0xc0) === 0x80) length--;
        if (!length) break;
        if (meta.block && !isUtf8(raw.subarray(0, length))) fail("MALFORMED_FILE", "invalid_utf8_slice", start);
        const text = raw.toString("utf8", 0, length);
        const nextOffset = start + length < size ? start + length : null;
        const result = { ...meta, status: "ok", offset: start, text, nextOffset };
        const excess = jsonBytes(result) - DEFAULT_MAX_RESPONSE_BYTES;
        if (excess <= 0) return result;
        length -= Math.min(excess, Math.ceil(length / 2));
    }
    if (raw.length) fail("ITEM_TOO_LARGE", "utf8_character_exceeds_slice", start);
    return { ...meta, status: "empty", offset: start, text: "", nextOffset: null };
};

const textLines = async (read, size, first, last, limit, scan) => {
    const lines = [];
    let line = scan.index + 1;
    let lineOffset = scan.pos;
    let parts = [];
    let length = 0;
    let bytes = 0;
    const result = (nextLine = null) => {
        if (nextLine !== null) scan.next = { pos: lineOffset, index: nextLine - 1 };
        return { mode: "text", status: lines.length ? "ok" : "empty", offset: first, offsetUnit: "line",
            lines, nextOffset: nextLine, nextLine };
    };
    const append = (chunk, end) => {
        if (line >= first) {
            length += chunk.length;
            if (length > DEFAULT_MAX_RESPONSE_BYTES) {
                if (lines.length) return false;
                fail("ITEM_TOO_LARGE", "line_exceeds_budget_use_byte_offset", lineOffset);
            }
            parts.push(chunk);
            if (end) {
                const value = Buffer.concat(parts, length).toString("utf8").replace(/\r$/, "");
                bytes += jsonBytes(value) + 1;
                if (bytes + 256 > DEFAULT_MAX_RESPONSE_BYTES) {
                    if (lines.length) return false;
                    fail("ITEM_TOO_LARGE", "line_exceeds_budget_use_byte_offset", lineOffset);
                }
                lines.push(value);
                parts = [];
                length = 0;
            }
        }
        return true;
    };
    const stop = Math.min(size, scan.pos + MAX_SCAN_BYTES);
    for (let pos = scan.pos; pos < size;) {
        if (pos >= stop || (pos > scan.pos && scan.expired())) {
            if (lineOffset === scan.pos) {
                return { mode: "text", status: "empty", lines, offsetUnit: "byte", offset: lineOffset,
                    truncated: true, nextOffset: pos, hint: "单行过长，请省略行号，改用字节 offset 从 nextOffset 继续读取。" };
            }
            return { ...result(line), truncated: true, nextByteOffset: lineOffset,
                hint: "达到扫描上限，请用 nextLine 作为 lineStart 继续读取。" };
        }
        const raw = await read(pos, Math.min(CHUNK, stop - pos));
        for (let start = 0; start < raw.length;) {
            const newline = raw.indexOf(10, start);
            const end = newline < 0 ? raw.length : newline;
            const closed = newline >= 0 || pos + end === size;
            if (!append(raw.subarray(start, end), closed)) return result(line);
            if (!closed) break;
            line++;
            lineOffset = pos + end + (newline >= 0 ? 1 : 0);
            if (lineOffset === size && !lines.length && line <= first) {
                fail("OUT_OF_RANGE", "line_after_eof", lineOffset);
            }
            if (line > last || lineOffset === size) return result();
            if (lines.length >= limit) return result(line);
            start = end + 1;
        }
        pos += raw.length;
    }
    if (size && line < first) fail("OUT_OF_RANGE", "line_after_eof", size);
    return result();
};

const readBlockText = async (slice, meta, start, limit, findText, budget, expired) => {
    const { block } = meta;
    if (!block.known) fail("INVALID_ARGUMENT", "unknown_text_block");
    const needle = Buffer.from(findText ?? "");
    let pos = start;
    while (needle.length) {
        if (budget < needle.length || (pos > start && expired())) {
            return { ...meta, status: "empty", offset: start, nextOffset: pos, truncated: true,
                hint: "达到搜索上限，请在同一块内按 nextOffset 继续搜索。" };
        }
        const bytes = await slice(pos, Math.min(block.payloadLength - pos, 64 * 1024, budget));
        budget -= bytes.length;
        const match = bytes.indexOf(needle);
        if (match >= 0) {
            pos += match;
            break;
        }
        if (pos + bytes.length === block.payloadLength) {
            return { ...meta, status: "missing", offset: start, nextOffset: null };
        }
        pos += bytes.length - needle.length + 1;
    }
    return textBytes(slice, block.payloadLength, pos, limit, meta);
};

const readTlv = async (read, size, { offset, limit, binDataTypes, blockIndex, encoding, findText }, scan) => {
    const filter = binDataTypes ? new Set(binDataTypes) : null;
    const blocks = [];
    const start = offset ?? 0;
    const page = (nextOffset, status = blocks.length ? "ok" : "empty") => ({
        mode: "bin_tlv", status, offset: start, offsetUnit: "byte", blocks, nextOffset,
    });
    if (blockIndex === undefined && start > size) fail("OUT_OF_RANGE", "offset_after_eof", start);
    const continuation = (pos, index, truncated = false) => {
        scan.next = { pos, index };
        return { ...page(pos), nextBlockIndex: index, ...(truncated && {
            truncated: true, hint: "达到扫描上限，请按 nextOffset 继续列出块头，或重试原 blockIndex。",
        }) };
    };
    let remaining = DEFAULT_MAX_RESPONSE_BYTES - 512;
    let buffer = Buffer.alloc(0);
    let base = 0;
    let budget = MAX_SCAN_BYTES;
    for (let { pos, index } = scan; pos < size; index++) {
        if (pos > scan.pos && scan.expired()) return continuation(pos, index, true);
        if (size - pos < TLV_HEADER) fail("MALFORMED_FILE", "short_tlv_header", pos);
        if (pos + TLV_HEADER > base + buffer.length) {
            if (budget < TLV_HEADER) return continuation(pos, index, true);
            base = pos;
            buffer = await read(pos, Math.min(size - pos, CHUNK, budget));
            budget -= buffer.length;
        }
        const header = buffer.subarray(pos - base, pos - base + TLV_HEADER);
        const dataSize = header.readBigUInt64LE(0);
        const [dataType, paddingLength, instrVersion, reserve] = header.subarray(8);
        const payloadOffset = pos + TLV_HEADER;
        const sourceBytes = dataType === 1 ? SOURCE_PATH_BYTES : 0;
        const physical = dataSize + BigInt(sourceBytes);
        if (dataSize < BigInt(paddingLength) || physical > BigInt(size - payloadOffset)) {
            fail("MALFORMED_FILE", "invalid_tlv_length_or_padding", pos);
        }
        const end = payloadOffset + Number(physical);
        const block = {
            blockIndex: index, headerOffset: pos, dataType, known: KNOWN_TYPES.has(dataType),
            paddingLength, instrVersion, reserve, dataSize: Number(dataSize),
            ...(sourceBytes ? { sourcePathOffset: payloadOffset, sourcePathLength: sourceBytes } : {}),
            payloadOffset: payloadOffset + sourceBytes, payloadLength: Number(dataSize) - paddingLength,
        };
        if (blockIndex === index) {
            if (filter && !filter.has(dataType)) fail("OUT_OF_RANGE", "block_does_not_match_type", pos);
            const totalBytes = block.payloadLength;
            if (start > totalBytes) fail("OUT_OF_RANGE", "offset_outside_payload", start);
            const slice = (pos, length) => read(block.payloadOffset + pos, length);
            const meta = { mode: "bin_tlv", block, totalBytes, offsetUnit: sourceBytes ? "payload_byte" : "block_byte" };
            if (encoding === "utf8" || findText !== undefined) {
                if (findText && budget < Buffer.byteLength(findText)) return continuation(pos, index, true);
                scan.next = { pos, index };
                return readBlockText(slice, { ...meta, encoding: "utf8" }, start, limit, findText, budget, scan.expired);
            }
            const raw = await slice(start, Math.min(limit, MAX_BINARY_SLICE, totalBytes - start));
            return {
                ...meta, status: !raw.length ? "empty" : block.known ? "ok" : "unknown",
                segment: "payload", offset: start, encoding: "base64",
                data: raw.toString("base64"), bytesRead: raw.length,
                nextOffset: start + raw.length < totalBytes ? start + raw.length : null,
            };
        }
        if (blockIndex === undefined) {
            if (pos < start && start < end) fail("OUT_OF_RANGE", "offset_not_tlv_header", start);
            if (pos >= start && (!filter || filter.has(dataType))) {
                remaining -= jsonBytes(block) + 1;
                if (blocks.length >= limit || remaining < 0) return continuation(pos, index);
                blocks.push(block);
            }
        }
        pos = end;
    }
    if (blockIndex !== undefined) return { mode: "bin_tlv", status: "missing", blockIndex, nextOffset: null, offsetUnit: "block_byte" };
    return page(null, blocks.length ? "ok" : filter && size && start < size ? "missing" : "empty");
};

/**
 * Text uses inclusive 1-based lines or 0-based byte offsets. A line page resumes via lineStart.
 * TLV listing uses absolute header offsets. All block reads use payload-relative bytes,
 * excluding SOURCE host paths and trailing padding regardless of encoding.
 */
export const readLocalFile = async ({ filePath, mode = "text", lineStart, lineEnd, offset, limit,
    binDataTypes, blockIndex, encoding, findText, signal, expectedIdentity } = {}) => {

    const lineMode = lineStart !== undefined || lineEnd !== undefined;
    if (!["text", "bin_tlv"].includes(mode) || (offset !== undefined && !integer(offset))
        || (encoding !== undefined && !["utf8", "base64"].includes(encoding))
        || (encoding === "base64" && (mode !== "bin_tlv" || findText !== undefined))
        || (limit !== undefined && !integer(limit, 1)) || (blockIndex !== undefined && !integer(blockIndex))
        || (findText !== undefined && (blockIndex === undefined || typeof findText !== "string" || Buffer.byteLength(findText) > 256))
        || (lineMode && (mode !== "text" || offset !== undefined || !integer(lineStart ?? 1, 1)
            || !integer(lineEnd ?? Number.MAX_SAFE_INTEGER, lineStart ?? 1)))
        || (mode === "text" && (binDataTypes !== undefined || blockIndex !== undefined))
        || (binDataTypes !== undefined && (!Array.isArray(binDataTypes) || binDataTypes.length > 256
            || !binDataTypes.every((type) => integer(type) && type < 256)))) {
        fail("INVALID_ARGUMENT", "invalid_slice_parameters");
    }
    const started = performance.now();
    const expired = () => performance.now() - started >= SCAN_MS;
    const check = (position) => {
        if (signal?.aborted) fail("TOOL_CANCELLED", "cancelled", position);
        // Paginated scans stop at a complete boundary, not midway through an I/O.
        if (!lineMode && mode !== "bin_tlv" && expired()) fail("SCAN_LIMIT", "scan_deadline", position);
    };
    let handle;
    try {
        check();
        const { path, stat: before } = await inspectPath(filePath);
        const identity = fileIdentity(before);
        if (expectedIdentity !== undefined && !sameFileNode(identity, expectedIdentity)) fail("STALE_SOURCE", "identity_mismatch");
        handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
            | (constants.O_NONBLOCK ?? 0));
        const opened = await handle.stat({ bigint: true });
        if (process.platform === "win32" && before.dev === 0n) opened.dev = 0n;
        if (!opened.isFile() || !sameFileNode(identity, fileIdentity(opened))) fail("STALE_SOURCE", "file_replaced");
        if (opened.size > BigInt(Number.MAX_SAFE_INTEGER)) fail("OUT_OF_RANGE", "file_size_out_of_range");
        const size = Number(opened.size);
        const read = async (position, length) => {
            check(position);
            const buffer = Buffer.allocUnsafe(length);
            for (let filled = 0; filled < length;) {
                const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled);
                check(position + filled);
                if (!bytesRead) fail("STALE_SOURCE", "file_shortened", position + filled);
                filled += bytesRead;
            }
            return buffer;
        };
        const key = (lineMode ? "line:" : "tlv:") + pathKey(path) + ":" + identity;
        const target = lineMode ? (lineStart ?? 1) - 1 : blockIndex ?? offset ?? 0;
        const scan = { ...resumeScan(key, target, mode === "bin_tlv" && blockIndex === undefined), expired };
        const result = mode === "bin_tlv"
            ? await readTlv(read, size, { offset, blockIndex, binDataTypes, encoding, findText,
                limit: blockIndex === undefined ? Math.min(limit ?? 64, 128) : Math.min(limit ?? DEFAULT_MAX_RESPONSE_BYTES, DEFAULT_MAX_RESPONSE_BYTES) }, scan)
            : lineMode ? await textLines(read, size, lineStart ?? 1, lineEnd ?? Number.MAX_SAFE_INTEGER, Math.min(limit ?? 100, 200), scan)
                : await textBytes(read, size, offset ?? 0, Math.min(limit ?? CHUNK, DEFAULT_MAX_RESPONSE_BYTES));
        const afterStat = await lstat(path, { bigint: true });
        if (!sameFileNode(identity, fileIdentity(afterStat))
            || pathKey(await realpath(path)) !== pathKey(path)) fail("STALE_SOURCE", "file_changed");
        check();
        if (scan.next && identity === fileIdentity(afterStat)) remember(key, scan.next);
        return result;
    } catch (err) {
        if (err?.reason || err?.code === 'PATH_FORBIDDEN') throw err;
        if (err?.code === "ENOENT" && (handle || expectedIdentity !== undefined)) fail("STALE_SOURCE", "file_disappeared");
        fail(err?.code === "ENOENT" ? "FILE_NOT_FOUND" : "FILE_READ_FAILED", "file_unavailable");
    } finally {
        await handle?.close();
    }
};
