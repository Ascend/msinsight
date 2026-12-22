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
export const DEFAULT_MAX_ROWS = 200;
export const DEFAULT_MAX_RESPONSE_BYTES = 30 * 1024;
export const MAX_TOOL_RESPONSE_BYTES = 32 * 1024;
export const MAX_SQL_LENGTH = 65536;
export const MAX_QUERY_ROWS = 1000;

const FORBIDDEN_KEYWORDS = new Set([
    "INSERT",
    "UPDATE",
    "DELETE",
    "MERGE",
    "DROP",
    "ALTER",
    "CREATE",
    "ATTACH",
    "DETACH",
    "PRAGMA",
    "VACUUM",
    "REINDEX",
    "ANALYZE",
    "BEGIN",
    "COMMIT",
    "ROLLBACK",
    "SAVEPOINT",
]);

const FORBIDDEN_FUNCTIONS = new Set([
    "LOAD_EXTENSION",
    "FTS3_TOKENIZER", "READFILE", "WRITEFILE", "EDIT", "ZIPFILE", "SHELL",
]);
const SCHEMA_PRAGMAS = new Set(["TABLE_INFO", "TABLE_XINFO", "INDEX_LIST", "FOREIGN_KEY_LIST"]);

const unquote = (token) => token?.type === "word" ? token.upper
    : ["quoted_ident", "string"].includes(token?.type) ? token.value.slice(1, -1).toUpperCase() : "";

const isSchemaPragma = (tokens) => {
    if (tokens[1]?.type !== "word") return false;
    if (tokens[1].upper === "TABLE_LIST") return tokens.length === 2;
    return SCHEMA_PRAGMAS.has(tokens[1].upper) && tokens.length === 5
        && tokens[2].type === "lparen" && ["word", "quoted_ident", "string"].includes(tokens[3].type)
        && tokens[4].type === "rparen";
};

const isWordStart = (ch) => /[A-Za-z_]/.test(ch);
const isWordPart = (ch) => /[A-Za-z0-9_]/.test(ch);
const isDigit = (ch) => ch >= "0" && ch <= "9";
const isWhitespace = (ch) => ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\v";

const scanEscapedQuote = (sql, start, quoteChar) => {
    let index = start + 1;
    while (index < sql.length) {
        if (sql[index] === quoteChar) {
            if (sql[index + 1] === quoteChar) {
                index += 2;
                continue;
            }
            return index + 1;
        }
        index += 1;
    }
    return -1;
};

/**
 * Tokenize SQL in a single pass, stripping comments while preserving literals and identifiers.
 * @param {string} sql
 * @returns {{ ok: true, tokens: Array<{ type: string, value: string, upper?: string }>, commentStrippedSql: string } | { ok: false, reason: string }}
 */
export const tokenizeSql = (sql) => {
    const tokens = [];
    const strippedParts = [];
    let segmentStart = 0;
    let index = 0;

    while (index < sql.length) {
        const ch = sql[index];
        const next = sql[index + 1];

        if (isWhitespace(ch)) {
            index += 1;
            continue;
        }

        if (ch === "-" && next === "-") {
            if (index > segmentStart) strippedParts.push(sql.slice(segmentStart, index));
            strippedParts.push(" ");
            index += 2;
            while (index < sql.length && sql[index] !== "\n") index += 1;
            segmentStart = index;
            continue;
        }

        if (ch === "/" && next === "*") {
            if (index > segmentStart) strippedParts.push(sql.slice(segmentStart, index));
            const closeIndex = sql.indexOf("*/", index + 2);
            if (closeIndex === -1) {
                return { ok: false, reason: "unterminated_block_comment" };
            }
            strippedParts.push(" ");
            index = closeIndex + 2;
            segmentStart = index;
            continue;
        }

        if (ch === "'") {
            const end = scanEscapedQuote(sql, index, "'");
            if (end === -1) return { ok: false, reason: "unterminated_string_literal" };
            tokens.push({ type: "string", value: sql.slice(index, end) });
            index = end;
            continue;
        }

        if (ch === '"' || ch === "`") {
            const end = scanEscapedQuote(sql, index, ch);
            if (end === -1) return { ok: false, reason: "unterminated_quoted_identifier" };
            tokens.push({ type: "quoted_ident", value: sql.slice(index, end) });
            index = end;
            continue;
        }

        if (ch === "[") {
            const closeBracket = sql.indexOf("]", index + 1);
            if (closeBracket === -1) return { ok: false, reason: "unterminated_quoted_identifier" };
            tokens.push({ type: "quoted_ident", value: sql.slice(index, closeBracket + 1) });
            index = closeBracket + 1;
            continue;
        }

        if (ch === ";") {
            tokens.push({ type: "semicolon", value: ";" });
            index += 1;
            continue;
        }

        if (ch === "(") {
            tokens.push({ type: "lparen", value: "(" });
            index += 1;
            continue;
        }

        if (ch === ")") {
            tokens.push({ type: "rparen", value: ")" });
            index += 1;
            continue;
        }

        if (isWordStart(ch)) {
            let end = index + 1;
            while (end < sql.length && isWordPart(sql[end])) end += 1;
            const value = sql.slice(index, end);
            tokens.push({ type: "word", value, upper: value.toUpperCase() });
            index = end;
            continue;
        }

        if (isDigit(ch)) {
            let end = index + 1;
            while (end < sql.length && /[0-9A-Fa-f_xX.]/.test(sql[end])) end += 1;
            tokens.push({ type: "number", value: sql.slice(index, end) });
            index = end;
            continue;
        }

        tokens.push({ type: "other", value: ch });
        index += 1;
    }

    if (segmentStart < sql.length) {
        strippedParts.push(sql.slice(segmentStart));
    }

    return {
        ok: true,
        tokens,
        commentStrippedSql: strippedParts.join(""),
    };
};

export function validateReadOnlySql(sql) {
    if (typeof sql !== "string" || !sql.trim() || sql.length > MAX_SQL_LENGTH || sql.includes("\0")) {
        return { ok: false, reason: "invalid_sql" };
    }
    const parsed = tokenizeSql(sql);
    if (!parsed.ok) return parsed;
    const { tokens } = parsed;
    if (tokens.at(-1)?.type === "semicolon") tokens.pop();
    if (tokens[0]?.upper === "PRAGMA" && isSchemaPragma(tokens)) return { ok: true, normalizedSql: sql };
    const explain = tokens[0]?.upper === "EXPLAIN";
    const head = explain ? (tokens[1]?.upper === "QUERY" && tokens[2]?.upper === "PLAN" ? 3 : 1) : 0;
    if (!["SELECT", "WITH"].includes(tokens[head]?.upper)) return { ok: false, reason: "select_only" };
    // A comma starts another table only in a FROM list, not in a projection or function.
    const parents = [];
    let inFrom = false;
    let projection = false;
    let table = false;
    for (const [i, token] of tokens.entries()) {
        if (token.type === "semicolon") return { ok: false, reason: "multiple_statements" };
        const name = unquote(token);
        const call = tokens[i + 1]?.type === "lparen";
        const alias = projection && tokens[i - 1]?.upper === "AS" && !call;
        if ((!alias && FORBIDDEN_KEYWORDS.has(token.upper)) || (name.startsWith("PRAGMA_") && (table || call)) ||
            (call && FORBIDDEN_FUNCTIONS.has(name))) return { ok: false, reason: "forbidden_sql" };
        if (token.type === "lparen") {
            parents.push({ inFrom, projection });
            inFrom = table;
            projection = false;
        } else if (token.type === "rparen") {
            ({ inFrom, projection } = parents.pop() ?? { inFrom: false, projection: false });
            table = false;
        } else if ((token.upper === "FROM" && tokens[i - 1]?.upper !== "DISTINCT") || token.upper === "JOIN") {
            projection = false;
            inFrom = true;
            table = true;
        } else {
            if (["SELECT", "WHERE", "GROUP", "HAVING", "ORDER", "WINDOW", "LIMIT", "UNION", "EXCEPT", "INTERSECT"].includes(token.upper)) {
                inFrom = false;
                projection = token.upper === "SELECT";
            }
            table = (token.upper === "IN" && !call) || (inFrom && token.value === ",") ||
                (table && (token.value === "." || tokens[i + 1]?.value === "."));
        }
    }
    return { ok: true, normalizedSql: parsed.commentStrippedSql.trim().replace(/;$/, ""), isExplain: explain };
}

const bytes = value => Buffer.byteLength(JSON.stringify(value));
const cell = value => {
    if (typeof value === "bigint") return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
    return value instanceof Uint8Array ? `<BLOB ${value.length} bytes>` : value;
};

// Never cut a JSON row or silently omit an oversize first row.
export function shapeQueryResult(rows, { columns, maxRows = DEFAULT_MAX_ROWS, maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES } = {}) {
    const result = { columns: columns ?? [], rows: [], truncated: false, returnedRows: 0 };
    let remaining = Math.min(maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES) - 256 - bytes(result.columns);
    for (const row of rows) {
        if (!columns && !result.rows.length) {
            result.columns = Object.keys(row);
            remaining -= bytes(result.columns);
        }
        if (result.rows.length >= Math.min(MAX_QUERY_ROWS, maxRows)) {
            result.truncated = true;
            break;
        }
        const normalized = Object.fromEntries(Object.entries(row).map(([k, v]) => [k, cell(v)]));
        remaining -= bytes(normalized) + 1;
        if (remaining < 0) {
            result.truncated = true;
            break;
        }
        result.rows.push(normalized);
    }
    if (bytes(result.columns) + 256 > Math.min(maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES)) {
        result.columns = [];
        result.truncated = true;
    }
    result.returnedRows = result.rows.length;
    if (result.truncated) result.hint = "结果已截断，请改用 COUNT/SUM/GROUP BY 聚合、减少查询列、使用 substr() 或配合 ORDER BY 与 LIMIT/OFFSET 分段查询。";
    return result;
}
