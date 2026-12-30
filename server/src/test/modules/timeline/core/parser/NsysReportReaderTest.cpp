/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This file is part of MindStudio Insight, licensed under Mulan PSL v2.
 * You may obtain a copy at http://license.coscl.org.cn/MulanPSL2
 */

#include <algorithm>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <random>
#include <string>
#include <vector>

#include <gtest/gtest.h>

#include "NsysReportFixture.h"
#include "NsysFlowMatcher.h"
#include "NsysReportReader.h"
#include "NsysTraceDbWriter.h"
#include "TextTraceDatabase.h"
#include "NsysWire.h"

namespace Dic::Module::Timeline {
namespace {
using namespace NsysTest;
using NsysReportReaderTest = NsysReportFileFixture;

TEST_F(NsysReportReaderTest, DecodesSupportedActivitiesAndResolvesNames) {
    Write(Report(Block(Message(Events())), "lz4", "9999@1@1"));
    std::string error;
    NsysReadStats stats;
    std::vector<NsysEventKind> kinds;
    bool success = NsysReportReader::Read(
        report.u8string(),
        [&](const NsysEvent &e) {
            kinds.push_back(e.kind);
            EXPECT_EQ(e.globalPid, PID);
            switch (e.kind) {
            case NsysEventKind::CudaApi:
                EXPECT_EQ(e.globalTid, TID);
                EXPECT_EQ(e.name, "cudaLaunchKernel_v7000");
                EXPECT_TRUE(e.hasReturnValue);
                break;
            case NsysEventKind::Kernel:
                EXPECT_EQ(e.name, "vectorized_elementwise_kernel");
                EXPECT_EQ(e.demangledName, "full kernel name");
                EXPECT_EQ(e.demangledNameId, 2U);
                EXPECT_EQ(e.correlationId, 146U);
                EXPECT_EQ(e.streamId, 7U);
                EXPECT_EQ(e.end - e.start, 1664U);
                EXPECT_EQ(e.blockX, 128U);
                break;
            case NsysEventKind::Memcpy:
                EXPECT_EQ(e.bytes, 64U);
                EXPECT_FALSE(e.hasCorrelationId);
                break;
            case NsysEventKind::Memset:
                EXPECT_EQ(e.bytes, 128U);
                EXPECT_EQ(e.value, 17U);
                break;
            case NsysEventKind::Synchronization:
                EXPECT_EQ(e.syncType, 3U);
                break;
            default:
                ADD_FAILURE() << "Unexpected event in CUDA fixture";
                break;
            }
        },
        {}, error, &stats);
    ASSERT_TRUE(success) << error;
    const std::vector<NsysEventKind> expected{NsysEventKind::CudaApi, NsysEventKind::Kernel, NsysEventKind::Memcpy,
        NsysEventKind::Memset, NsysEventKind::Synchronization};
    EXPECT_EQ(kinds, expected);
    EXPECT_EQ(stats.skippedTypes.at(113), 1U);
    EXPECT_EQ(stats.missingNames, 0U);
    EXPECT_EQ(stats.version, "9999.1.1");
}

TEST_F(NsysReportReaderTest, DecodesBothMemcpyEncodingsAndRejectsMismatchedDetails) {
    const auto gpu = Number(1, 100) + Number(2, 140) + Number(4, 2) + Number(5, 1) + Number(6, 7) + Number(8, PID);
    const auto copy = Blob(102, Number(1, 4096) + Number(2, 1) + Number(4, 0) + Number(5, 2) + Number(16, 1));
    const auto events = Envelope(80, 107, gpu + Number(3, 11) + copy) + Envelope(142, 107, gpu + Number(3, 12) + copy) +
        Envelope(142, 107, gpu + Blob(103, Number(1, 128))) + Envelope(142, 107, gpu);
    Write(Report(Block(Message(events)), "lz4", "2026@3@1"));
    std::vector<uint64_t> correlations;
    NsysReadStats stats;
    std::string error;
    ASSERT_TRUE(NsysReportReader::Read(
        report.u8string(),
        [&](const NsysEvent &event) {
            EXPECT_EQ(event.kind, NsysEventKind::Memcpy);
            EXPECT_EQ(event.globalPid, PID);
            EXPECT_EQ(event.deviceId, 2U);
            EXPECT_EQ(event.contextId, 1U);
            EXPECT_EQ(event.streamId, 7U);
            EXPECT_EQ(event.end - event.start, 40U);
            EXPECT_EQ(event.bytes, 4096U);
            EXPECT_EQ(event.copyKind, 1U);
            EXPECT_EQ(event.srcKind, 0U);
            EXPECT_EQ(event.dstKind, 2U);
            EXPECT_EQ(event.copyCount, 1U);
            EXPECT_TRUE(event.hasCorrelationId);
            correlations.push_back(event.correlationId);
        },
        {}, error, &stats))
        << error;
    EXPECT_EQ(correlations, (std::vector<uint64_t>{11, 12}));
    EXPECT_EQ(stats.skippedTypes.at(142), 2U);
}

TEST_F(NsysReportReaderTest, WritesOnlyDeviceGraphExecutionsOnTheirStream) {
    const auto host = Number(1, 90) + Number(2, 95) + Number(3, 17) + Number(6, 1) + Number(7, 3) + Number(13, TID);
    const auto gpu =
        Number(1, 100) + Number(2, 140) + Number(3, 17) + Number(4, 2) + Number(5, 1) + Number(6, 7) + Number(8, PID);
    const auto events = Envelope(48, 108, host) + Envelope(130, 107, gpu + Blob(107, Number(1, 3) + Number(2, 4))) +
        Envelope(127, 107, gpu + Blob(106, Number(1, 22) + Number(2, 3))) +
        Envelope(131, 108, host + Blob(37, Number(1, 3) + Number(2, 4))) +
        Envelope(132, 108, host + Blob(38, Number(1, 3))) + Envelope(130, 107, gpu + Blob(106, Number(1, 3)));
    Write(Report(Block(Message(events)), "lz4", "2025@5@1", {}, Blob(1, "cudaGraphLaunch")));
    std::recursive_mutex mutex;
    TextTraceDatabase db(mutex);
    std::string error;
    ASSERT_TRUE(db.OpenDb(databasePath.u8string(), true));
    ASSERT_TRUE(NsysTraceDbWriter::Write(report.u8string(), db, {}, error)) << error;
    EXPECT_EQ(db.GetValueFromStatusInfoTable("nsys_slice_count"), "2");
    EXPECT_EQ(db.GetValueFromStatusInfoTable("nsys_flow_count"), "2");
    EXPECT_EQ(db.GetValueFromStatusInfoTable("nsys_gpu_max_duration"), "40");
    auto stmt = db.CreatPreparedStatement(
        "SELECT s.name,s.timestamp,s.duration,s.correlation_id,m.global_pid,m.device_id,m.context_id,m.stream_id,"
        "json_extract(d.args,'$.graphId') AS graph_id,json_extract(d.args,'$.graphExecId') AS graph_exec_id "
        "FROM slice s JOIN nsys_details d ON s.detail_id=d.id JOIN nsys_track_meta m USING(track_id) "
        "WHERE s.cat='CUDA graph' AND m.track_kind='gpu_stream'");
    ASSERT_NE(stmt, nullptr);
    auto result = stmt->ExecuteQuery();
    ASSERT_NE(result, nullptr);
    ASSERT_TRUE(result->Next());
    EXPECT_EQ(result->GetString("name"), "CUDA graph");
    EXPECT_EQ(result->GetUint64("timestamp"), 100U);
    EXPECT_EQ(result->GetUint64("duration"), 40U);
    EXPECT_EQ(result->GetUint64("correlation_id"), 17U);
    EXPECT_EQ(result->GetUint64("global_pid"), PID);
    EXPECT_EQ(result->GetUint64("device_id"), 2U);
    EXPECT_EQ(result->GetUint64("context_id"), 1U);
    EXPECT_EQ(result->GetUint64("stream_id"), 7U);
    EXPECT_EQ(result->GetUint64("graph_id"), 3U);
    EXPECT_EQ(result->GetUint64("graph_exec_id"), 4U);
    EXPECT_FALSE(result->Next());
}

TEST_F(NsysReportReaderTest, DecodesThreadAnnotationsAndResolvesProcessScopedDomains) {
    constexpr uint64_t otherPid = PID + (1ULL << 24);
    auto nvtx = [](uint64_t type, uint64_t tid, const std::string &fields) {
        return Envelope(type, 102, Number(1, type) + Number(9, tid) + fields);
    };
    auto times = Number(2, 10) + Number(10, 12);
    auto domain = Number(13, 7);
    auto events = nvtx(59, TID, domain + times + Number(12, 3)) + nvtx(34, TID, Number(2, 13) + Blob(7, "marked")) +
        nvtx(60, TID, times + Number(11, TID + 1) + Blob(7, "async")) +
        nvtx(75, TID, domain + Number(2, UINT64_MAX) + Blob(7, "CCCL")) +
        nvtx(75, otherPid + 2, domain + Number(2, 0) + Blob(7, "NCCL")) + nvtx(59, TID, Number(2, 90)) +
        nvtx(60, TID, Number(2, 99) + Number(10, 98));
    Write(Report(Block(Message(events)), "lz4", "2030@1", {}, Blob(1, "registered range")));
    NsysReadStats stats;
    NsysTrackNames names;
    std::string error;
    std::vector<std::string> labels;
    ASSERT_TRUE(NsysReportReader::Read(
        report.u8string(),
        [&](const NsysEvent &e) {
            EXPECT_EQ(e.kind, NsysEventKind::Nvtx);
            EXPECT_EQ(e.globalPid, PID);
            EXPECT_EQ(e.globalTid, TID);
            EXPECT_FALSE(e.hasCorrelationId);
            EXPECT_EQ(e.domainId, e.eventType == 59 ? 7U : 0U);
            EXPECT_EQ(e.endGlobalTid, e.eventType == 60 ? TID + 1 : 0U);
            EXPECT_EQ(e.end - e.start, e.eventType == 34 ? 0U : 2U);
            labels.emplace_back(e.name);
        },
        {}, error, &stats, {}, &names))
        << error;
    EXPECT_EQ(labels, (std::vector<std::string>{"registered range", "marked", "async"}));
    EXPECT_EQ(names.domains.at({PID, 7}), "CCCL");
    EXPECT_EQ(names.domains.at({otherPid, 7}), "NCCL");
    EXPECT_EQ(stats.skippedEvents, 2U);
}

TEST_F(NsysReportReaderTest, DecodesOsRuntimeCallsWithoutCudaCorrelations) {
    auto api = Number(1, 9) + Number(2, 10) + Number(3, 42) + Number(7, 3) + Number(13, TID);
    std::string events;
    for (unsigned int apiClass : {27, 31, 32, 103}) {
        events += Envelope(48, 108, api + Number(6, apiClass));
    }
    Write(Report(Block(Message(events)), "lz4", "2030@1", {}, Blob(1, "poll")));
    std::vector<uint64_t> classes;
    NsysReadStats stats;
    std::string error;
    ASSERT_TRUE(NsysReportReader::Read(
        report.u8string(),
        [&](const NsysEvent &e) {
            EXPECT_EQ(e.kind, NsysEventKind::OsRuntime);
            EXPECT_EQ(e.name, "poll");
            EXPECT_EQ(e.globalTid, TID);
            EXPECT_FALSE(e.hasCorrelationId);
            classes.push_back(e.eventClass);
        },
        {}, error, &stats))
        << error;
    EXPECT_EQ(classes, (std::vector<uint64_t>{27, 31, 32}));
    EXPECT_EQ(stats.skippedApiClasses.at(103), 1U);
}

TEST_F(NsysReportReaderTest, ReadsThreadProfilerOverheadWithoutCountingCudaOrCpuActivity) {
    constexpr uint64_t start = (1ULL << 53) + 23;
    constexpr uint64_t tid = (1ULL << 62) | TID;
    const auto host = [](const std::string &payload) { return Envelope(48, 108, payload); };
    const auto overhead = Number(1, start) + Number(2, start + 930) + Number(6, 3);
    const auto owner = Number(13, tid);
    const auto events = host(overhead + owner + Number(7, 3) + Number(3, 146) + Number(8, 3) + Number(20, 1)) +
        host(overhead + owner) + host(overhead + owner + Number(7, 999)) + host(overhead) +
        host(overhead + Number(13, 0)) + host(overhead + Number(13, UINT64_MAX)) +
        host(Number(1, 10) + Number(2, 9) + Number(6, 3) + owner);
    Write(Report(Block(Message(events)), "lz4", "2025@5@1", {}, Blob(1, "TLS allocation")));
    NsysTrackNames tracks;
    NsysReadStats stats;
    std::vector<std::string> names;
    std::string error;
    ASSERT_TRUE(NsysReportReader::Read(
        report.u8string(),
        [&](const NsysEvent &event) {
            EXPECT_EQ(event.kind, NsysEventKind::ProfilerOverhead);
            EXPECT_EQ(event.globalTid, tid);
            EXPECT_EQ(event.globalPid, (1ULL << 62) | PID);
            EXPECT_EQ(event.start, start);
            EXPECT_EQ(event.end, start + 930);
            EXPECT_FALSE(event.hasCorrelationId);
            EXPECT_FALSE(event.hasReturnValue);
            EXPECT_EQ(event.overheadType, event.name == "TLS allocation" ? 3U : 0U);
            names.emplace_back(event.name);
        },
        {}, error, &stats, {}, &tracks))
        << error;
    EXPECT_EQ(names, (std::vector<std::string>{"TLS allocation", "Unknown", "Unknown"}));
    EXPECT_EQ(stats.skippedEvents, 4U);
    EXPECT_TRUE(tracks.traceEvents.empty());
    EXPECT_TRUE(tracks.cpuUsage.empty());
}

TEST_F(NsysReportReaderTest, EstimatesCpuFromConsecutiveOsRuntimeCallsPerThread) {
    constexpr uint64_t otherPid = PID + (1ULL << 24);
    auto call = [](uint64_t tid, uint64_t start, uint64_t end, uint64_t apiClass = 27) {
        return Envelope(48, 108, Number(1, start) + Number(2, end) + Number(6, apiClass) + Number(13, tid));
    };
    // The nested [20, 30] call leaves the outer [10, 40] active. Each process has a gap of 10 ns.
    const auto firstBlock = Block(Message(call(TID, 50, 52) + call(TID, 10, 40) + call(TID, 25, 49, 31)));
    const auto secondBlock =
        Block(Message(call(TID, 20, 30) + call(otherPid + 1, 10, 20) + call(otherPid + 1, 30, 35)));
    Write(Report(firstBlock + secondBlock));
    NsysTrackNames tracks;
    std::string error;
    ASSERT_TRUE(NsysReportReader::Read(
        report.u8string(), [](const NsysEvent &) {}, {}, error, nullptr, {}, &tracks))
        << error;
    EXPECT_DOUBLE_EQ(tracks.cpuUsage.at(PID), 0.5);
    EXPECT_DOUBLE_EQ(tracks.cpuUsage.at(otherPid), 0.5);
}

TEST_F(NsysReportReaderTest, IgnoresGapsCoveredByNestedAndOverlappingOsRuntimeCalls) {
    const auto call = [](uint64_t start, uint64_t end) {
        return Envelope(48, 108, Number(1, start) + Number(2, end) + Number(6, 27) + Number(13, TID));
    };
    // The union is [10, 80]. The gaps between the inner calls are covered by the outer call.
    const auto events = call(10, 60) + call(15, 17) + call(20, 30) + call(45, 75) + call(75, 80);
    Write(Report(Block(Message(events))));
    NsysTrackNames tracks;
    std::string error;
    size_t count = 0;
    ASSERT_TRUE(NsysReportReader::Read(
        report.u8string(), [&](const NsysEvent &) { ++count; }, {}, error, nullptr, {}, &tracks))
        << error;
    EXPECT_EQ(count, 5U);
    EXPECT_TRUE(tracks.cpuUsage.empty());
}

TEST_F(NsysReportReaderTest, PrefersMatchingCpuSwitchesAcrossInterleavedCores) {
    constexpr uint64_t otherPid = PID + (1ULL << 24);
    auto contextSwitch = [](uint64_t tid, uint64_t cpu, uint64_t time, bool schedIn) {
        return Envelope(41, 106, Number(1, time) + Number(3, cpu) + Number(4, schedIn) + Number(6, tid));
    };
    auto osrt = [](uint64_t start) {
        return Envelope(48, 108, Number(1, start) + Number(2, start + 1) + Number(6, 27) + Number(13, TID));
    };
    const auto switches = contextSwitch(TID, 0, 100, true) + contextSwitch(otherPid + 2, 1, 10, true) +
        contextSwitch(otherPid + 2, 1, 30, false) + contextSwitch(TID, 0, 160, false) +
        contextSwitch(TID, 0, 170, false) + contextSwitch(TID, 0, 180, true);
    Write(Report(Block(Message(osrt(10) + osrt(1000) + switches))));
    NsysTrackNames tracks;
    std::string error;
    size_t count = 0;
    ASSERT_TRUE(NsysReportReader::Read(
        report.u8string(), [&](const NsysEvent &) { ++count; }, {}, error, nullptr, {}, &tracks))
        << error;
    EXPECT_EQ(count, 2U);
    EXPECT_DOUBLE_EQ(tracks.cpuUsage.at(PID), 0.75);
    EXPECT_DOUBLE_EQ(tracks.cpuUsage.at(otherPid), 0.25);
}

TEST_F(NsysReportReaderTest, StoresProcessAndThreadNamesUsingFullOwnerIds) {
    const auto process = Envelope(27, 113, Number(2, PID) + Blob(5, "/usr/bin/other") + Blob(6, "python3"));
    const auto other = Envelope(27, 113, Number(2, PID ^ (1ULL << 48)) + Blob(5, "C:\\bin\\another.exe"));
    const auto trailer = Message(Blob(1, Number(2, 1) + Number(3, 10) + Number(4, TID)) +
        Blob(1, Number(2, 3) + Number(3, 20) + Number(4, TID)));
    Write(Report(Block(Message(Events() + process + other)), "lz4", "2025@5@1", trailer, Blob(1, "worker")));
    std::recursive_mutex mutex;
    TextTraceDatabase db(mutex);
    std::string error;
    ASSERT_TRUE(db.OpenDb(databasePath.u8string(), true));
    ASSERT_TRUE(NsysTraceDbWriter::Write(report.u8string(), db, {}, error)) << error;
    auto stmt = db.CreatPreparedStatement("SELECT process_name,thread_name,track_kind FROM nsys_track_meta");
    ASSERT_NE(stmt, nullptr);
    auto rows = stmt->ExecuteQuery();
    ASSERT_NE(rows, nullptr);
    while (rows->Next()) {
        EXPECT_EQ(rows->GetString(0), "python3");
        EXPECT_EQ(rows->GetString(1), rows->GetString(2) == "cuda_api" ? "worker" : "");
    }
    NsysTrackNames names;
    ASSERT_TRUE(NsysReportReader::Read(report.u8string(), [](const NsysEvent &) {}, {}, error, nullptr, {}, &names));
    EXPECT_EQ(names.processes.at(PID ^ (1ULL << 48)), "another.exe");
}

TEST_F(NsysReportReaderTest, MalformedOptionalNamesDoNotPreventCudaImport) {
    const auto malformed = Envelope(27, 113, std::string(1, '\x0f'));
    Write(Report(Block(Message(Events() + malformed)), "lz4", "2030@1", std::string(1, '\xff')));
    NsysTrackNames tracks;
    std::string error;
    size_t count = 0;
    ASSERT_TRUE(NsysReportReader::Read(
        report.u8string(), [&](const NsysEvent &) { ++count; }, {}, error, nullptr, {}, &tracks))
        << error;
    EXPECT_EQ(count, 5U);
    EXPECT_TRUE(tracks.processes.empty());
    EXPECT_TRUE(tracks.threads.empty());
}

TEST_F(NsysReportReaderTest, InvalidUtf8OptionalNamesStayNullInTimeline) {
    const std::string invalid(1, '\xff');
    const auto process = Envelope(27, 113, Number(2, PID) + Blob(6, invalid));
    const auto trailer = Message(Blob(1, Number(2, 3) + Number(4, TID)));
    Write(Report(Block(Message(Events() + process)), "lz4", "2025@5@1", trailer, Blob(1, invalid)));
    std::recursive_mutex mutex;
    TextTraceDatabase db(mutex);
    std::string error;
    ASSERT_TRUE(db.OpenDb(databasePath.u8string(), true));
    ASSERT_TRUE(NsysTraceDbWriter::Write(report.u8string(), db, {}, error)) << error;
    auto stmt = db.CreatPreparedStatement("SELECT count(*) AS n FROM nsys_track_meta "
                                          "WHERE process_name IS NOT NULL OR thread_name IS NOT NULL");
    ASSERT_NE(stmt, nullptr);
    auto rows = stmt->ExecuteQuery();
    ASSERT_TRUE(rows && rows->Next());
    EXPECT_EQ(rows->GetInt64("n"), 0);
}

TEST_F(NsysReportReaderTest, SkipsBoundedUnsupportedRecordsAndKeepsLegacySyncTypeZero) {
    const auto api = Number(1, 9) + Number(2, 10) + Number(7, 0) + Number(13, TID);
    std::string events = Envelope(48, 108, api + Number(6, 103));
    for (auto wire : {3, 4, 6, 7}) {
        events += Envelope(48, 108, api + Number(6, 0) + Var(123 * 8 + wire));
    }
    const auto device = Number(1, 15) + Number(2, 22) + Number(4, 0) + Number(5, 1) + Number(6, 7) + Number(8, PID);
    events += Envelope(106, 107, device + Blob(105, Number(2, 0) + Blob(200, "future")));
    Write(Report(Block(Message(events))));
    std::string error;
    NsysReadStats stats;
    unsigned int count = 0;
    ASSERT_TRUE(NsysReportReader::Read(
        report.u8string(),
        [&](const NsysEvent &event) {
            ++count;
            EXPECT_EQ(event.kind, NsysEventKind::Synchronization);
            EXPECT_EQ(event.detailFields, 1U << 2);
            EXPECT_EQ(event.deprecatedSyncType, 0U);
        },
        {}, error, &stats))
        << error;
    EXPECT_EQ(count, 1U);
    EXPECT_EQ(stats.eventBlocks, 1U);
    EXPECT_EQ(stats.skippedEvents, 5U);
    EXPECT_EQ(stats.skippedApiClasses.at(103), 1U);
}

TEST_F(NsysReportReaderTest, RejectsUnsupportedWireOutsideTheActivityBoundary) {
    Write(Report(Block(Message(Var(1 * 8 + 6) + Events()))));
    std::string error;
    EXPECT_FALSE(NsysReportReader::Read(report.u8string(), [](const NsysEvent &) { ADD_FAILURE(); }, {}, error));
    EXPECT_NE(error.find("wire type"), std::string::npos);
}

TEST_F(NsysReportReaderTest, ReadsActivitiesWhenTheVersionLabelIsUnrecognized) {
    Write(Report(Block(Message(Events())), "lz4", "preview"));
    NsysReadStats stats;
    std::string error;
    size_t events = 0;
    ASSERT_TRUE(NsysReportReader::Read(
        report.u8string(), [&](const NsysEvent &) { ++events; }, {}, error, &stats))
        << error;
    EXPECT_EQ(events, 5U);
    EXPECT_TRUE(stats.version.empty());
}

TEST_F(NsysReportReaderTest, ShiftsPreCaptureActivitiesAndFlowEndpointsTogether) {
    const auto host = Number(1, -30) + Number(2, 5) + Number(3, 17) + Number(6, 0) + Number(7, 0) + Number(13, TID);
    const auto gpu = Number(4, 0) + Number(5, 1) + Number(6, 7) + Number(8, PID);
    const auto kernel = Number(1, 10) + Number(2, 15) + Number(3, 17) + gpu + Blob(101, Number(2, 1));
    const auto sync = Number(1, -60) + Number(2, -40) + gpu + Blob(105, Number(4, 3));
    const auto mark = Number(1, 34) + Number(2, -20) + Blob(7, "capture") + Number(9, TID);
    // The earliest event is in a later block. A per-block adjustment would break alignment.
    Write(Report(Block(Message(Envelope(48, 108, host) + Envelope(79, 107, kernel))) +
            Block(Message(Envelope(106, 107, sync) + Envelope(34, 102, mark))),
        "lz4", "2026@6@1"));
    std::recursive_mutex mutex;
    TextTraceDatabase db(mutex);
    std::string error;
    ASSERT_TRUE(db.OpenDb(databasePath.u8string(), true));
    ASSERT_TRUE(NsysTraceDbWriter::Write(report.u8string(), db, {}, error)) << error;
    EXPECT_EQ(db.GetValueFromStatusInfoTable("nsys_timestamp_shift_ns"), "60");
    EXPECT_EQ(db.GetValueFromStatusInfoTable("nsys_flow_max_duration"), "40");
    auto stmt = db.CreatPreparedStatement(
        "SELECT s.timestamp,s.end_time,f.timestamp AS endpoint,f.end_time AS target FROM slice s "
        "LEFT JOIN flow f ON f.slice_id=s.id ORDER BY s.id");
    ASSERT_NE(stmt, nullptr);
    auto rows = stmt->ExecuteQuery();
    ASSERT_NE(rows, nullptr);
    ASSERT_TRUE(rows->Next());
    EXPECT_EQ(rows->GetUint64("timestamp"), 30U);
    EXPECT_EQ(rows->GetUint64("end_time"), 65U);
    EXPECT_EQ(rows->GetUint64("endpoint"), 30U);
    EXPECT_EQ(rows->GetUint64("target"), 70U);
    ASSERT_TRUE(rows->Next());
    EXPECT_EQ(rows->GetUint64("timestamp"), 70U);
    EXPECT_EQ(rows->GetUint64("endpoint"), 70U);
    ASSERT_TRUE(rows->Next());
    EXPECT_EQ(rows->GetUint64("timestamp"), 0U);
    EXPECT_EQ(rows->GetUint64("end_time"), 20U);
    ASSERT_TRUE(rows->Next());
    EXPECT_EQ(rows->GetUint64("timestamp"), 40U);
    EXPECT_EQ(rows->GetUint64("end_time"), 40U);
    EXPECT_FALSE(rows->Next());
}

TEST_F(NsysReportReaderTest, RejectsOverflowWhenCombiningDistantTimestamps) {
    const auto mark = [](int64_t time) {
        return Envelope(34, 102, Number(1, 34) + Number(2, time) + Blob(7, "mark") + Number(9, TID));
    };
    Write(Report(Block(Message(mark(-1) + mark(INT64_MAX)))));
    std::recursive_mutex mutex;
    TextTraceDatabase db(mutex);
    std::string error;
    ASSERT_TRUE(db.OpenDb(databasePath.u8string(), true));
    EXPECT_FALSE(NsysTraceDbWriter::Write(report.u8string(), db, {}, error));
    EXPECT_NE(error.find("time span"), std::string::npos);
}

TEST_F(NsysReportReaderTest, WritesExactSliceIdsAndNanosecondsForOverlappingApiExecution) {
    // Multiple GPU activities have identical start times on the same track.
    auto sync = Number(1, KERNEL_START) + Number(2, KERNEL_END) + Number(3, 146) + Number(4, 0) + Number(5, 1) +
        Number(6, UINT32_MAX) + Number(8, PID) + Blob(105, Number(2, 0));
    Write(Report(Block(Message(Events() + Envelope(106, 107, sync)))));
    std::recursive_mutex mutex;
    TextTraceDatabase db(mutex);
    std::string error;
    ASSERT_TRUE(db.OpenDb(databasePath.u8string(), true));
    ASSERT_TRUE(NsysTraceDbWriter::Write(report.u8string(), db, {}, error)) << error;
    EXPECT_EQ(db.GetValueFromStatusInfoTable("nsys_timestamp_shift_ns"), "0");
    EXPECT_EQ(db.GetValueFromStatusInfoTable("nsys_slice_count"), "6");
    EXPECT_EQ(db.GetValueFromStatusInfoTable("nsys_flow_count"), "2");
    EXPECT_EQ(db.GetValueFromStatusInfoTable("nsys_flow_max_duration"), "100");
    EXPECT_TRUE(db.CheckStringInColumn("nsys_strings", "text", "full kernel name"));
    EXPECT_TRUE(db.CheckStringInColumn("thread", "thread_name", "Synchronization"));
    auto stmt = db.CreatPreparedStatement(
        "SELECT flow_id,slice_id,s.timestamp,s.duration,s.name FROM flow f JOIN slice s "
        "ON f.slice_id=s.id AND f.track_id=s.track_id AND f.timestamp=s.timestamp ORDER BY f.id");
    ASSERT_NE(stmt, nullptr);
    auto result = stmt->ExecuteQuery();
    ASSERT_NE(result, nullptr);
    ASSERT_TRUE(result->Next());
    EXPECT_EQ(result->GetUint64("slice_id"), 1U);
    auto edge = result->GetString("flow_id");
    ASSERT_TRUE(result->Next());
    EXPECT_EQ(result->GetString("flow_id"), edge);
    EXPECT_EQ(result->GetUint64("slice_id"), 2U);
    EXPECT_EQ(result->GetUint64("timestamp"), KERNEL_START);
    EXPECT_EQ(result->GetUint64("duration"), 1664U);
    EXPECT_EQ(result->GetString("name"), "vectorized_elementwise_kernel");
    EXPECT_FALSE(result->Next());
}

TEST_F(NsysReportReaderTest, RejectsInvalidLayoutsWithoutPartialEvents) {
    auto event = Block(Message(Events()));
    auto truncated = Report(event);
    truncated.pop_back();
    auto invalidHeader = Report(event);
    invalidHeader.front() = 'X';
    const auto badMatch = Var(3) + Var(16) + std::string("\0\0\0", 3);
    for (const auto &data : {invalidHeader, truncated, Report(event, "invalid", "9999@1@1"), Report(badMatch),
             Report(Block(Message(Envelope(113, 108, ""))))}) {
        Write(data);
        std::string error;
        ASSERT_FALSE(NsysReportReader::Read(report.u8string(), [](const NsysEvent &) { ADD_FAILURE(); }, {}, error));
        EXPECT_FALSE(error.empty());
    }
}

TEST_F(NsysReportReaderTest, BoundsSkippedTypeCoverageAndAccountsForUnindexedRecords) {
    std::string events = Events(); // Contains one skipped record of type 113.
    events += Blob(1, Blob(108, "")); // No record type.
    for (uint64_t i = 0; i < 512; ++i) {
        events += Envelope(1000 + i, 108, "");
    }
    Write(Report(Block(Message(events))));
    std::string error;
    NsysReadStats stats;
    ASSERT_TRUE(NsysReportReader::Read(report.u8string(), [](const NsysEvent &) {}, {}, error, &stats)) << error;
    EXPECT_EQ(stats.skippedTypes.size(), 512U);
    EXPECT_EQ(stats.skippedTypes.count(UINT64_MAX), 0U);
    EXPECT_EQ(stats.skippedEvents, 514U);
}

TEST_F(NsysReportReaderTest, RollsBackCancelledImport) {
    Write(Report(Block(Message(Events()))));
    std::recursive_mutex mutex;
    TextTraceDatabase db(mutex);
    ASSERT_TRUE(db.OpenDb(databasePath.u8string(), true));
    bool cancelled = false;
    std::string error;
    EXPECT_FALSE(NsysTraceDbWriter::Write(
        report.u8string(), db, [&] { return cancelled; }, error,
        [&](unsigned int progress) { cancelled = progress > 0; }));
    EXPECT_NE(error.find("cancel"), std::string::npos);
    EXPECT_FALSE(db.CheckTableExist("slice"));
}

TEST_F(NsysReportReaderTest, KeepsEveryEdgeAcrossBatchesAndSortsStreamsNumerically) {
    constexpr uint64_t owner = (1ULL << 63) + PID;
    const auto correlation = Number(3, UINT64_MAX);
    std::string events = Envelope(
        48, 108, Number(1, 10) + Number(2, 11) + correlation + Number(6, 1) + Number(7, 0) + Number(13, owner + 14));
    for (unsigned i = 0; i < 70; ++i) {
        const auto gpu = Number(1, 12) + Number(2, 13) + correlation + Number(4, 0) + Number(5, 1) +
            Number(6, i % 2 == 0 ? 10 : 2) + Number(8, owner);
        events += Envelope(79, 107, gpu + Blob(101, Number(1, 2) + Number(2, 1)));
    }
    Write(Report(Block(Message(events))));
    std::recursive_mutex mutex;
    TextTraceDatabase db(mutex);
    std::string error;
    ASSERT_TRUE(db.OpenDb(databasePath.u8string(), true));
    ASSERT_TRUE(NsysTraceDbWriter::Write(report.u8string(), db, {}, error)) << error;
    EXPECT_EQ(db.GetValueFromStatusInfoTable("nsys_slice_count"), "71");
    EXPECT_EQ(db.GetValueFromStatusInfoTable("nsys_flow_count"), "140");
    auto stmt = db.CreatPreparedStatement(
        "SELECT global_pid, stream_id, (SELECT count(*) FROM nsys_strings) names, "
        "(SELECT count(DISTINCT slice_id) FROM flow WHERE type='f') endpoints "
        "FROM nsys_track_meta JOIN thread USING(track_id) WHERE track_kind='gpu_stream' ORDER BY thread_sort_index");
    ASSERT_NE(stmt, nullptr);
    auto rows = stmt->ExecuteQuery();
    ASSERT_NE(rows, nullptr);
    ASSERT_TRUE(rows->Next());
    EXPECT_EQ(static_cast<uint64_t>(rows->GetInt64("global_pid")), owner);
    EXPECT_EQ(rows->GetUint64("stream_id"), 2U);
    EXPECT_EQ(rows->GetUint64("names"), 1U);
    EXPECT_EQ(rows->GetUint64("endpoints"), 70U);
    ASSERT_TRUE(rows->Next());
    EXPECT_EQ(rows->GetUint64("stream_id"), 10U);
}

TEST_F(NsysReportReaderTest, KernelsWithDistinctCorrelationsShareOnePayloadAcrossBatches) {
    std::string events;
    for (unsigned i = 1; i <= 70; ++i) {
        const auto gpu = Number(1, i) + Number(2, i + 1) + Number(3, i) + Number(4, 0) + Number(5, 1) + Number(6, 2) +
            Number(8, PID);
        events += Envelope(79, 107, gpu + Blob(101, Number(1, 2) + Number(2, 1)));
    }
    Write(Report(Block(Message(events))));
    std::recursive_mutex mutex;
    TextTraceDatabase db(mutex);
    std::string error;
    ASSERT_TRUE(db.OpenDb(databasePath.u8string(), true));
    ASSERT_TRUE(NsysTraceDbWriter::Write(report.u8string(), db, {}, error)) << error;
    auto stmt = db.CreatPreparedStatement(
        "SELECT (SELECT count(*) FROM nsys_details) payloads, "
        "count(DISTINCT correlation_id) correlations FROM slice JOIN nsys_details ON detail_id=nsys_details.id");
    ASSERT_NE(stmt, nullptr);
    auto rows = stmt->ExecuteQuery();
    ASSERT_NE(rows, nullptr);
    ASSERT_TRUE(rows->Next());
    EXPECT_EQ(rows->GetUint64("payloads"), 1U);
    EXPECT_EQ(rows->GetUint64("correlations"), 70U);
}

TEST_F(NsysReportReaderTest, ReportsFullDiskAndRollsBack) {
    Write(Report(Block(Message(Events()))));
    std::recursive_mutex mutex;
    TextTraceDatabase db(mutex);
    ASSERT_TRUE(db.OpenDb(databasePath.u8string(), true));
    ASSERT_TRUE(db.ExecSql("PRAGMA max_page_count=4"));
    std::string error;
    EXPECT_FALSE(NsysTraceDbWriter::Write(report.u8string(), db, {}, error));
    EXPECT_NE(error.find("full"), std::string::npos) << error;
    EXPECT_FALSE(db.CheckTableExist("slice"));
}

TEST_F(NsysReportReaderTest, KeepsUnknownNameIdAndTrueZeroDuration) {
    const auto zeroDuration = Number(1, 32) + Number(2, 32) + Number(6, 0) + Number(7, 999) + Number(13, TID);
    Write(Report(Block(Message(Envelope(48, 108, zeroDuration)))));
    NsysReadStats stats;
    std::string error;
    size_t count = 0;
    ASSERT_TRUE(NsysReportReader::Read(
        report.u8string(),
        [&](const NsysEvent &e) {
            EXPECT_EQ(e.name, "String ID 999");
            EXPECT_EQ(e.end, e.start);
            EXPECT_FALSE(e.hasCorrelationId);
            EXPECT_FALSE(e.hasReturnValue);
            ++count;
        },
        {}, error, &stats))
        << error;
    EXPECT_EQ(count, 1U);
    EXPECT_EQ(stats.missingNames, 1U);
}

TEST(NsysWireTest, CopiesOverlappingMatchesAndRejectsUnexpectedLength) {
    const std::string compressed = std::string("\x14"
                                               "A\x01\x00\x50"
                                               "BCDEF",
        10);
    EXPECT_EQ(NsysWire::UnpackLz4(compressed, 14, {}), "AAAAAAAAABCDEF");
    EXPECT_THROW(NsysWire::UnpackLz4(compressed, 13, {}), std::runtime_error);
    EXPECT_THROW(NsysWire::UnpackLz4(compressed, 15, {}), std::runtime_error);
}

TEST(NsysFlowMatcherTest, KeepsOneToManyEdgesAndDoesNotCrossProcessesOrAmbiguousOrigins) {
    NsysFlowMatcher matcher;
    constexpr uint64_t largeTime = (1ULL << 53) + 37;
    constexpr uint64_t otherPid = PID + (1ULL << 24);
    matcher.Record(true, {PID, 1, largeTime, 1, 1});
    matcher.Record(false, {PID, 1, largeTime + 1, 2, 2});
    matcher.Record(false, {PID, 1, largeTime + 2, 2, 3});
    matcher.Record(true, {otherPid, 1, largeTime + 2, 3, 4});
    matcher.Record(false, {otherPid, 1, largeTime + 3, 4, 5});
    matcher.Record(false, {otherPid, 1, largeTime, 4, 6}); // GPU precedes API.
    matcher.Record(false, {otherPid, (1ULL << 32) + 1, largeTime + 4, 4, 7});
    matcher.Record(true, {PID, 2, largeTime, 1, 8});
    matcher.Record(true, {PID, 2, largeTime + 1, 1, 9});
    matcher.Record(false, {PID, 2, largeTime + 4, 2, 10});
    std::vector<uint64_t> edges;
    auto counts = matcher.Match(
        [&](const NsysFlowEndpoint &host, const NsysFlowEndpoint &gpu, uint64_t edgeId) {
            EXPECT_EQ(host.ownerPid, gpu.ownerPid);
            EXPECT_EQ(host.timestamp, gpu.trackId == 4 ? largeTime + 2 : largeTime);
            EXPECT_GT(gpu.timestamp, largeTime);
            EXPECT_EQ(gpu.correlationId, 1U);
            edges.push_back(edgeId);
        },
        {});
    EXPECT_EQ(edges, (std::vector<uint64_t>{1, 2, 3}));
    EXPECT_EQ(counts.matched, 3U);
    EXPECT_EQ(counts.missing, 1U);
    EXPECT_EQ(counts.ambiguous, 1U);
    EXPECT_EQ(counts.beforeHost, 1U);
}

TEST(NsysFlowMatcherTest, CancelsUnmatchedOnlyFlowQuery) {
    bool stop = false;
    NsysFlowMatcher matcher;
    for (uint32_t i = 0; i < 8192; ++i) {
        matcher.Record(false, {PID, i, i, 1, i});
    }
    EXPECT_THROW(matcher.Match([](const auto &, const auto &, uint64_t) { ADD_FAILURE(); }, [&] { return stop; },
                     [&](unsigned int progress) { stop = progress > 0; }),
        std::runtime_error);
    EXPECT_TRUE(stop);
}
} // namespace
} // namespace Dic::Module::Timeline
