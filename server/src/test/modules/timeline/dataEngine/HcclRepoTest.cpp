/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2025 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 * -------------------------------------------------------------------------
 */
#include <gtest/gtest.h>
#include <limits>
#include "HcclRepo_mock_data.h"
#include "CommucationOpTable.h"
#include "HcclRepo.h"
#include "../../../DatabaseTestCaseMockUtil.h"
#include "EnumHcclDataTypeTable.h"
#include "TableDefaultMock.h"
#include "MetaDataCacheManager.h"
#include "TrackInfoManager.h"
#include "TimelineMemoryDatabaseFixture.h"
using namespace Dic::TimeLine::HcclRepo::Mock;
using namespace Dic::Global::PROFILER::MockUtil;
using namespace Dic::TimeLine::Table::Default::Mock;
class HcclRepoTest : public ::testing::Test {
  protected:
    const std::string opTableSql =
        "CREATE TABLE COMMUNICATION_OP (opName INTEGER,startNs INTEGER,endNs INTEGER,connectionId INTEGER,groupName "
        "INTEGER,opId INTEGER PRIMARY KEY,deviceId INTEGER,relay INTEGER,retry INTEGER,dataType INTEGER,algType "
        "INTEGER,count "
        "NUMERIC,opType INTEGER, waitNs INTEGER);";
    const std::string dataTypeDataSql = "CREATE TABLE ENUM_HCCL_DATA_TYPE (id INTEGER PRIMARY KEY,name TEXT);";
    const std::string stringIdsSql = "CREATE TABLE STRING_IDS (id INTEGER PRIMARY KEY,value TEXT);";
    const std::string taskSql = "CREATE TABLE TASK (startNs INTEGER,endNs INTEGER,deviceId INTEGER,connectionId "
                                "INTEGER,globalTaskId INTEGER,globalPid INTEGER,taskType INTEGER,contextId "
                                "INTEGER,streamId INTEGER,taskId INTEGER,modelId INTEGER, depth integer);";
    const std::string taskInfoSql =
        "CREATE TABLE COMMUNICATION_TASK_INFO (name INTEGER,globalTaskId INTEGER,taskType INTEGER,planeId "
        "INTEGER,groupName INTEGER,notifyId INTEGER,rdmaType INTEGER,srcRank INTEGER,dstRank INTEGER,transportType "
        "INTEGER,size INTEGER,dataType INTEGER,linkType INTEGER,bandwidth NUMERIC,opId INTEGER);";
    const std::string linkTypeSql = "CREATE TABLE ENUM_HCCL_LINK_TYPE (id INTEGER PRIMARY KEY,name TEXT);";
    const std::string rdmaSql = "CREATE TABLE ENUM_HCCL_RDMA_TYPE (id INTEGER PRIMARY KEY,name TEXT);";
    const std::string transSql = "CREATE TABLE ENUM_HCCL_TRANSPORT_TYPE (id INTEGER PRIMARY KEY,name TEXT);";

    void SetUp() override { TrackInfoManager::Instance().Reset(); }

    void TearDown() override { TrackInfoManager::Instance().Reset(); }

    void CreateTestTable(sqlite3 *db) const {
        DatabaseTestCaseMockUtil::CreateTable(db, taskSql);
        DatabaseTestCaseMockUtil::CreateTable(db, taskInfoSql);
        DatabaseTestCaseMockUtil::CreateTable(db, stringIdsSql);
        DatabaseTestCaseMockUtil::CreateTable(db, dataTypeDataSql);
        DatabaseTestCaseMockUtil::CreateTable(db, linkTypeSql);
        DatabaseTestCaseMockUtil::CreateTable(db, rdmaSql);
        DatabaseTestCaseMockUtil::CreateTable(db, transSql);
    }

    void TestPlaneQueryGroupSliceDetailInfoPrepare(HcclDependency &dependency, bool multipleCandidates = false) {
        sqlite3 *db = nullptr;
        DatabaseTestCaseMockUtil::OpenDB(db);
        CreateTestTable(db);
        std::string taskInsert =
            "INSERT INTO \"main\".\"TASK\" (\"startNs\", \"endNs\", \"deviceId\", \"connectionId\", "
            "\"globalTaskId\", \"globalPid\", \"taskType\", \"contextId\", \"streamId\", \"taskId\", "
            "\"modelId\", \"depth\") VALUES (1718180918997464923, 1718180918997464923, 0, 4294967295, "
            "1669, 2045554, 319, 4294967295, 16, 3730, 4294967295, 0);";
        DatabaseTestCaseMockUtil::InsertData(db, taskInsert);
        std::string taskInfoInsert =
            "INSERT INTO \"main\".\"COMMUNICATION_TASK_INFO\" (\"name\", \"globalTaskId\", \"taskType\", \"planeId\", "
            "\"groupName\", \"notifyId\", \"rdmaType\", \"srcRank\", \"dstRank\", \"transportType\", \"size\", "
            "\"dataType\", \"linkType\", \"bandwidth\", \"opId\") VALUES (377, 1669, 319, 0, 379, "
            "9223372036854775807, 4, 1, 2, 2, 40, 3, 2, 12345678900, 1);";
        DatabaseTestCaseMockUtil::InsertData(db, taskInfoInsert);
        if (multipleCandidates) {
            const std::string secondTaskInfoInsert =
                "INSERT INTO \"main\".\"COMMUNICATION_TASK_INFO\" (\"name\", \"globalTaskId\", \"taskType\", "
                "\"planeId\", \"groupName\", \"notifyId\", \"rdmaType\", \"srcRank\", \"dstRank\", "
                "\"transportType\", \"size\", \"dataType\", \"linkType\", \"bandwidth\", \"opId\") "
                "VALUES (377, 1669, 319, 0, 379, 100, 4, 2, 3, 2, 80, 3, 2, 1000000000, 2);";
            DatabaseTestCaseMockUtil::InsertData(db, secondTaskInfoInsert);
        }
        std::string dataTypeInsert =
            "INSERT INTO \"main\".\"ENUM_HCCL_DATA_TYPE\" (\"id\", \"name\") VALUES (3, 'INT16');";
        DatabaseTestCaseMockUtil::InsertData(db, dataTypeInsert);
        std::string linkInsert = "INSERT INTO \"main\".\"ENUM_HCCL_LINK_TYPE\" (\"id\", \"name\") VALUES (2, 'PCIE');";
        DatabaseTestCaseMockUtil::InsertData(db, linkInsert);
        std::string rdmaInsert =
            "INSERT INTO \"main\".\"ENUM_HCCL_RDMA_TYPE\" (\"id\", \"name\") VALUES (4, 'RDMA_SEND_OP');";
        DatabaseTestCaseMockUtil::InsertData(db, rdmaInsert);
        std::string transInsert =
            "INSERT INTO \"main\".\"ENUM_HCCL_TRANSPORT_TYPE\" (\"id\", \"name\") VALUES (2, 'LOCAL');";
        DatabaseTestCaseMockUtil::InsertData(db, transInsert);
        std::string strInsert = "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (319, 'kkkk'), (379, "
                                "'172.16.4.45%eth0_64000_0_1739179801171386');";
        DatabaseTestCaseMockUtil::InsertData(db, strInsert);
        dependency.taskTableMock = std::make_unique<TaskTableMock>();
        dependency.taskTableMock->SetDb(db);
        dependency.commucationTaskInfoTableMock = std::make_unique<CommucationTaskInfoTableMock>();
        dependency.commucationTaskInfoTableMock->SetDb(db);
        dependency.stringIdsTableMock = std::make_unique<StringIdsTableMock>();
        dependency.stringIdsTableMock->SetDb(db);
        dependency.enumHcclDataTypeTableMock = std::make_unique<EnumHcclDataTypeTableMock>();
        dependency.enumHcclDataTypeTableMock->SetDb(db);
        dependency.enumHcclRdmaTypeTableMock = std::make_unique<EnumHcclRdmaTypeTableMock>();
        dependency.enumHcclRdmaTypeTableMock->SetDb(db);
        dependency.enumHcclLinkTypeTableMock = std::make_unique<EnumHcclLinkTypeTableMock>();
        dependency.enumHcclLinkTypeTableMock->SetDb(db);
        dependency.enumHcclTransportTypeTableMock = std::make_unique<EnumHcclTransportTypeTableMock>();
        dependency.enumHcclTransportTypeTableMock->SetDb(db);
    }

    void TestMockGroupInfoCache() const {
        std::vector<ParallelGroupInfo> infos = {{"172.16.4.45%eth0_64000_0_1739179801171386", "tp", {"0", "5", "6"}}};
        MetaDataCacheManager::Instance().AddParallelGroupInfo(infos);
    }
};

TEST_F(HcclRepoTest, TestTimestampInTaskUsesClosedInterval) {
    TaskPO task;
    task.timestamp = 100;
    task.endTime = 200;
    EXPECT_FALSE(HcclRepo::IsTimestampInTask(task, 99));
    EXPECT_TRUE(HcclRepo::IsTimestampInTask(task, 100));
    EXPECT_TRUE(HcclRepo::IsTimestampInTask(task, 150));
    EXPECT_TRUE(HcclRepo::IsTimestampInTask(task, 200));
    EXPECT_FALSE(HcclRepo::IsTimestampInTask(task, 201));
}

TEST_F(HcclRepoTest, TestCommunicationTimestampPairingUsesOrdinalOrder) {
    std::vector<TaskPO> tasks = {{20, 300, 400}, {10, 100, 200}};
    tasks[0].globalTaskId = 7;
    tasks[1].globalTaskId = 7;
    std::vector<CommucationTaskInfoPO> infos(2);
    infos[0].id = 2;
    infos[0].globalTaskId = 7;
    infos[0].taskType = 22;
    infos[0].timestamp = 350;
    infos[1].id = 1;
    infos[1].globalTaskId = 7;
    infos[1].taskType = 11;
    infos[1].timestamp = 150;

    auto matches = HcclRepo::MatchCommunicationWithTimestamp(tasks, infos);

    ASSERT_EQ(matches.size(), 2);
    EXPECT_EQ(infos[matches.at(10)].taskType, 11);
    EXPECT_EQ(infos[matches.at(20)].taskType, 22);
}

TEST_F(HcclRepoTest, TestCommunicationCountMismatchRecoversByTimestampRange) {
    std::vector<TaskPO> tasks = {{10, 100, 200}, {20, 300, 400}};
    tasks[0].globalTaskId = 7;
    tasks[1].globalTaskId = 7;
    std::vector<CommucationTaskInfoPO> infos(1);
    infos[0].id = 3;
    infos[0].globalTaskId = 7;
    infos[0].timestamp = 350;

    auto matches = HcclRepo::MatchCommunicationWithTimestamp(tasks, infos);

    ASSERT_EQ(matches.size(), 1);
    EXPECT_EQ(matches.at(20), 0);
}

/**
 * 测试全量DB的hccl的group泳道的根据id空集合查询完整算子
 */
TEST_F(HcclRepoTest, test_QueryCompeteSliceByIds_group_track_with_empthIds) {
    HcclRepo hcclRepo;
    SliceQuery sliceQuery;
    std::vector<uint64_t> sliceIds;
    std::vector<CompeteSliceDomain> competeSliceVec;
    hcclRepo.QueryCompeteSliceByIds(sliceQuery, sliceIds, competeSliceVec);
    EXPECT_EQ(competeSliceVec.size(), 0);
}

/**
 * 测试全量DB的hccl下转化 SliceInterface 的情况
 */
TEST_F(HcclRepoTest, TestDynamicCastOfMultiSliceInterface) {
    std::shared_ptr<IBaseSliceRepo> hcclRepo = std::make_shared<HcclRepo>();
    // 转 IPythonFuncSlice 失败
    const auto pythonFuncRepo = dynamic_cast<IPythonFuncSlice *>(hcclRepo.get());
    EXPECT_EQ(pythonFuncRepo, nullptr);
    // 转 IFindSliceByNameList 失败
    const auto findSliceByNameList = dynamic_cast<IFindSliceByNameList *>(hcclRepo.get());
    EXPECT_EQ(findSliceByNameList, nullptr);
    // 转 IFindSliceByTimepointAndName 失败
    const auto findSliceByTimepointAndName = dynamic_cast<IFindSliceByTimepointAndName *>(hcclRepo.get());
    EXPECT_EQ(findSliceByTimepointAndName, nullptr);
    // 转 ITextSlice 失败
    const auto textSliceRepo = dynamic_cast<ITextSlice *>(hcclRepo.get());
    EXPECT_EQ(textSliceRepo, nullptr);
}

/**
 * 测试全量DB的hccl的group泳道的根据trackId查询所有简单算子，无对应track
 */
TEST_F(HcclRepoTest, test_QuerySimpleSliceWithOutNameByTrackId) {
    HcclRepo hcclRepo;
    SliceQuery sliceQuery;
    std::vector<uint64_t> sliceIds;
    std::vector<SliceDomain> sliceVec;
    hcclRepo.QuerySimpleSliceWithOutNameByTrackId(sliceQuery, sliceVec);
    EXPECT_EQ(sliceVec.size(), 0);
}

/**
 * 测试全量DB的hccl的group泳道的根据id集合查询完整算子,无对应track
 */
TEST_F(HcclRepoTest, test_QueryCompeteSliceByIds_group_track_with_track_empty) {
    HcclRepo hcclRepo;
    SliceQuery sliceQuery;
    std::vector<uint64_t> sliceIds = {1, 2, 3};
    std::vector<CompeteSliceDomain> competeSliceVec;
    hcclRepo.QueryCompeteSliceByIds(sliceQuery, sliceIds, competeSliceVec);
    EXPECT_EQ(competeSliceVec.size(), 0);
}

/**
 * 测试全量DB的hccl的group泳道的根据id集合查询完整算子,正常情况
 */
TEST_F(HcclRepoTest, test_QueryCompeteSliceByIds_group_track_with_normal) {
    TrackInfoManager::Instance().Reset();
    class TableMock : public Dic::Module::Timeline::CommucationOpTable {
      public:
        void ExcuteQuery(const std::string &fileId, std::vector<CommucationTaskOpPO> &result) override {
            QueryCompeteSliceByIdsGroupTrackWithNormalExcuteQuery(fileId, result);
            ClearThreadLocal();
        }
    };
    std::unique_ptr<Dic::Module::Timeline::CommucationOpTable> ptr = std::make_unique<TableMock>();
    HcclRepo hcclRepo;
    hcclRepo.SetCommucationOpTable(std::move(ptr));
    SliceQuery sliceQuery;
    sliceQuery.trackId = TrackInfoManager::Instance().GetTrackId("999", "yyy", "999group");
    std::vector<uint64_t> sliceIds = {1, 2, 3};
    std::vector<CompeteSliceDomain> competeSliceVec;
    hcclRepo.QueryCompeteSliceByIds(sliceQuery, sliceIds, competeSliceVec);
    const uint64_t expectSize = 2;
    EXPECT_EQ(competeSliceVec.size(), expectSize);
    auto it = competeSliceVec.begin();
    const uint64_t firstTimestamp = 22;
    EXPECT_EQ(it->timestamp, firstTimestamp);
    it++;
    const uint64_t lastTimestamp = 23;
    EXPECT_EQ(it->timestamp, lastTimestamp);
    TrackInfoManager::Instance().Reset();
}

/**
 * 测试全量DB的hccl的plane泳道的根据id集合查询完整算子,正常情况
 */
TEST_F(HcclRepoTest, test_QueryCompeteSliceByIds_plane_track_with_normal) {
    TrackInfoManager::Instance().Reset();
    class TaskMock : public Dic::Module::Timeline::TaskTable {
      public:
        void ExcuteQuery(const std::string &fileId, std::vector<TaskPO> &result) override {
            QueryCompeteSliceByIdsPlaneTrackWithTaskTableMock(fileId, result);
            ClearThreadLocal();
        }
    };
    class CommucationTaskInfoTableMock : public Dic::Module::Timeline::CommucationTaskInfoTable {
      public:
        void ExcuteQuery(const std::string &fileId, std::vector<CommucationTaskInfoPO> &result) override {
            QueryCompeteSliceByIdsPlaneTrackWithCommucationTaskInfoTableMock(fileId, result);
            ClearThreadLocal();
        }
    };
    std::unique_ptr<Dic::Module::Timeline::TaskTable> tPtr = std::make_unique<TaskMock>();
    std::unique_ptr<Dic::Module::Timeline::CommucationTaskInfoTable> cmPtr =
        std::make_unique<CommucationTaskInfoTableMock>();
    HcclRepo hcclRepo;
    hcclRepo.SetTaskTable(std::move(tPtr));
    hcclRepo.SetCommucationTaskInfoTable(std::move(cmPtr));
    SliceQuery sliceQuery;
    sliceQuery.trackId = TrackInfoManager::Instance().GetTrackId("999", "yyy", "999");
    std::vector<uint64_t> sliceIds = {1, 2, 3};
    std::vector<CompeteSliceDomain> competeSliceVec;
    hcclRepo.QueryCompeteSliceByIds(sliceQuery, sliceIds, competeSliceVec);
    const uint64_t expectSize = 2;
    EXPECT_EQ(competeSliceVec.size(), expectSize);
    auto it = competeSliceVec.begin();
    const uint64_t firstTimestamp = 15;
    EXPECT_EQ(it->timestamp, firstTimestamp);
    it++;
    const uint64_t lastTimestamp = 16;
    EXPECT_EQ(it->timestamp, lastTimestamp);
    TrackInfoManager::Instance().Reset();
}

/**
 * 测试全量DB的hccl的group泳道的根据trackId查询所有简单算子,正常情况
 */
TEST_F(HcclRepoTest, test_QuerySimpleSliceWithOutNameByTrackId_group_track_with_normal) {
    TrackInfoManager::Instance().Reset();
    class TaskMock : public Dic::Module::Timeline::TaskTable {
      public:
        void ExcuteQuery(const std::string &fileId, std::vector<TaskPO> &result) override {
            QueryGlobalTaskIdsByRankWithTaskTableMock(fileId, result);
            ClearThreadLocal();
        }
    };
    class CommucationTaskInfoTableMock : public Dic::Module::Timeline::CommucationTaskInfoTable {
      public:
        void ExcuteQuery(const std::string &fileId, std::vector<CommucationTaskInfoPO> &result) override {
            QueryOpIdsByGlabalTaskIdsForCommucationTaskInfoTable(fileId, result);
            ClearThreadLocal();
        }
    };
    class CommucationOpTableMock : public Dic::Module::Timeline::CommucationOpTable {
      public:
        void ExcuteQuery(const std::string &fileId, std::vector<CommucationTaskOpPO> &result) override {
            QuerySimpleSliceByIdsGroupTrackForCommucationOpTable(fileId, result);
            ClearThreadLocal();
        }
    };
    std::unique_ptr<Dic::Module::Timeline::TaskTable> tPtr = std::make_unique<TaskMock>();
    std::unique_ptr<Dic::Module::Timeline::CommucationTaskInfoTable> cmPtr =
        std::make_unique<CommucationTaskInfoTableMock>();
    std::unique_ptr<Dic::Module::Timeline::CommucationOpTable> copPtr = std::make_unique<CommucationOpTableMock>();
    class HcclRepoMockForGroup : public HcclRepo {
      protected:
        void QuerySimpleSliceFromGroupTrackByDevice(std::vector<CommucationTaskOpPO> &commucationTaskOpPOVec,
            const TrackInfo &trackInfo, const std::string &tid, const SliceQuery &sliceQuery) override {
            QuerySimpleSliceByIdsGroupTrackForCommucationOpTable(trackInfo.cardId, commucationTaskOpPOVec);
        }
    };
    HcclRepoMockForGroup hcclRepo;
    hcclRepo.SetTaskTable(std::move(tPtr));
    hcclRepo.SetCommucationTaskInfoTable(std::move(cmPtr));
    hcclRepo.SetCommucationOpTable(std::move(copPtr));
    SliceQuery sliceQuery;
    sliceQuery.trackId = TrackInfoManager::Instance().GetTrackId("999", "yyy", "999group");
    sliceQuery.endTime = UINT64_MAX;
    std::vector<SliceDomain> sliceVec;
    hcclRepo.QuerySimpleSliceWithOutNameByTrackId(sliceQuery, sliceVec);
    const uint64_t expectSize = 2;
    ASSERT_EQ(sliceVec.size(), expectSize);
    auto it = sliceVec.begin();
    const uint64_t firstTimestamp = 22;
    EXPECT_EQ(it->timestamp, firstTimestamp);
    it++;
    const uint64_t lastTimestamp = 23;
    EXPECT_EQ(it->timestamp, lastTimestamp);
    TrackInfoManager::Instance().Reset();
}

HcclRepo GetHcclRepoMock() {
    class TaskMock : public Dic::Module::Timeline::TaskTable {
      public:
        void ExcuteQuery(const std::string &fileId, std::vector<TaskPO> &result) override {
            QueryGlobalTaskIdsByRankWithTaskTableMock(fileId, result);
            ClearThreadLocal();
        }
    };
    class CommucationTaskInfoTableMock : public Dic::Module::Timeline::CommucationTaskInfoTable {
      public:
        void ExcuteQuery(const std::string &fileId, std::vector<CommucationTaskInfoPO> &result) override {
            QueryOpIdsByGlabalTaskIdsForCommucationTaskInfoTable(fileId, result);
            ClearThreadLocal();
        }
    };
    class CommucationOpTableMock : public Dic::Module::Timeline::CommucationOpTable {
      public:
        void ExcuteQuery(const std::string &fileId, std::vector<CommucationTaskOpPO> &result) override {
            QuerySimpleSliceByIdsGroupTrackForCommucationOpTable(fileId, result);
            ClearThreadLocal();
        }
    };
    class NpuInfoTableMock : public Dic::Module::Timeline::NpuInfoTable {
      public:
        void ExcuteQuery(const std::string &fileId, std::vector<NpuInfoPo> &result) override {
            QueryUniqueDeviceIdForNpuInfoTableMock(fileId, result);
            ClearThreadLocal();
        }
    };
    std::unique_ptr<Dic::Module::Timeline::TaskTable> tPtr = std::make_unique<TaskMock>();
    std::unique_ptr<Dic::Module::Timeline::CommucationTaskInfoTable> cmPtr =
        std::make_unique<CommucationTaskInfoTableMock>();
    std::unique_ptr<Dic::Module::Timeline::CommucationOpTable> copPtr = std::make_unique<CommucationOpTableMock>();
    std::unique_ptr<Dic::Module::Timeline::NpuInfoTable> niPtr = std::make_unique<NpuInfoTableMock>();
    HcclRepo hcclRepo;
    hcclRepo.SetTaskTable(std::move(tPtr));
    hcclRepo.SetCommucationTaskInfoTable(std::move(cmPtr));
    hcclRepo.SetCommucationOpTable(std::move(copPtr));
    std::unique_ptr<NpuInfoRepo> npr = std::make_unique<NpuInfoRepo>();
    npr->SetNpuInfoTable(std::move(niPtr));
    hcclRepo.SetNpuInfoRepo(std::move(npr));
    return hcclRepo;
}
/**
 * 测试全量DB的hccl的group泳道的根据trackId查询所有简单算子,正常情况
 */
TEST_F(HcclRepoTest, test_QuerySimpleSliceWithOutNameByTrackId_group_track_with_unique_key) {
    TrackInfoManager::Instance().Reset();
    HcclRepo baseRepo = GetHcclRepoMock();
    class HcclRepoMockForGroup : public HcclRepo {
      protected:
        void QuerySimpleSliceFromGroupTrackByDevice(std::vector<CommucationTaskOpPO> &commucationTaskOpPOVec,
            const TrackInfo &trackInfo, const std::string &tid, const SliceQuery &sliceQuery) override {
            QuerySimpleSliceByIdsGroupTrackForCommucationOpTable(trackInfo.cardId, commucationTaskOpPOVec);
        }
    };
    HcclRepoMockForGroup hcclRepo;
    SliceQuery sliceQuery;
    sliceQuery.endTime = UINT64_MAX;
    sliceQuery.trackId = TrackInfoManager::Instance().GetTrackId("999", "yyy", "999group");
    std::vector<SliceDomain> sliceVec;
    hcclRepo.QuerySimpleSliceWithOutNameByTrackId(sliceQuery, sliceVec);
    const uint64_t expectSize = 2;
    EXPECT_EQ(sliceVec.size(), expectSize);
    auto it = sliceVec.begin();
    const uint64_t firstTimestamp = 22;
    EXPECT_EQ(it->timestamp, firstTimestamp);
    it++;
    const uint64_t lastTimestamp = 23;
    EXPECT_EQ(it->timestamp, lastTimestamp);
    TrackInfoManager::Instance().Reset();
}

/**
 * 测试全量DB的hccl的plane泳道的根据trackId查询所有简单算子,正常情况
 */
TEST_F(HcclRepoTest, test_QuerySimpleSliceWithOutNameByTrackId_plane_track_with_normal) {
    TrackInfoManager::Instance().Reset();
    class TaskMock : public Dic::Module::Timeline::TaskTable {
      public:
        void ExcuteQuery(const std::string &fileId, std::vector<TaskPO> &result) override {
            QueryAllPlaneSliceForTaskTableMock(fileId, result);
            ClearThreadLocal();
        }
    };
    class CommucationTaskInfoTableMock : public Dic::Module::Timeline::CommucationTaskInfoTable {
      public:
        void ExcuteQuery(const std::string &fileId, std::vector<CommucationTaskInfoPO> &result) override {
            QueryOpIdsByGlabalTaskIdsForCommucationTaskInfoTable(fileId, result);
            ClearThreadLocal();
        }
    };
    std::unique_ptr<Dic::Module::Timeline::TaskTable> tPtr = std::make_unique<TaskMock>();
    std::unique_ptr<Dic::Module::Timeline::CommucationTaskInfoTable> cmPtr =
        std::make_unique<CommucationTaskInfoTableMock>();
    HcclRepo hcclRepo;
    hcclRepo.SetTaskTable(std::move(tPtr));
    hcclRepo.SetCommucationTaskInfoTable(std::move(cmPtr));
    SliceQuery sliceQuery;
    sliceQuery.trackId = TrackInfoManager::Instance().GetTrackId("999", "yyy", "999");
    sliceQuery.endTime = UINT64_MAX;
    std::vector<SliceDomain> sliceVec;
    hcclRepo.QuerySimpleSliceWithOutNameByTrackId(sliceQuery, sliceVec);
    const uint64_t expectSize = 2;
    EXPECT_EQ(sliceVec.size(), expectSize);
    auto it = sliceVec.begin();
    const uint64_t firstTimestamp = 28;
    EXPECT_EQ(it->timestamp, firstTimestamp);
    it++;
    const uint64_t lastTimestamp = 29;
    EXPECT_EQ(it->timestamp, lastTimestamp);
    TrackInfoManager::Instance().Reset();
}

/**
 * 测试查询group泳道详情
 */
TEST_F(HcclRepoTest, TestGroupQueryGroupSliceDetailInfo) {
    class HcclRepoMock : public HcclRepo {
      public:
        void SetMock(std::unique_ptr<CommucationOpTableMock> cTable, std::unique_ptr<EnumHcclDataTypeTable> eTable,
            std::unique_ptr<StringIdsTableMock> sTable) {
            commucationOpTable = std::move(cTable);
            enumHcclDataTypeTable = std::move(eTable);
            stringIdsTable = std::move(sTable);
        }
    };
    std::unique_ptr<CommucationOpTableMock> cTable = std::make_unique<CommucationOpTableMock>();
    std::unique_ptr<EnumHcclDataTypeTableMock> eTable = std::make_unique<EnumHcclDataTypeTableMock>();
    std::unique_ptr<StringIdsTableMock> sTable = std::make_unique<StringIdsTableMock>();
    sqlite3 *db = nullptr;
    DatabaseTestCaseMockUtil::OpenDB(db);
    DatabaseTestCaseMockUtil::CreateTable(db, opTableSql);
    DatabaseTestCaseMockUtil::CreateTable(db, dataTypeDataSql);
    DatabaseTestCaseMockUtil::CreateTable(db, stringIdsSql);
    std::string opInsert =
        "INSERT INTO \"main\".\"COMMUNICATION_OP\" (\"opName\", \"startNs\", \"endNs\", \"connectionId\", "
        "\"groupName\", \"opId\", \"relay\", \"retry\", \"dataType\", \"algType\", \"count\", \"opType\", \"waitNs\", "
        "\"deviceId\") "
        "VALUES (377, 1718180919002130516, 1718180919038847310, 7429, 379, 1, 1, 0, 5, 380, 5, 336, 2259745, 0);";
    std::string dataTypeInsert = "INSERT INTO \"main\".\"ENUM_HCCL_DATA_TYPE\" (\"id\", \"name\") VALUES (5, 'INT16');";
    std::string stringInsert = "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (377, 'mmmm');\n"
                               "INSERT INTO \"main\".\"STRING_IDS\" (\"id\", \"value\") VALUES (380, 'aaaa');";
    DatabaseTestCaseMockUtil::InsertData(db, opInsert);
    DatabaseTestCaseMockUtil::InsertData(db, dataTypeInsert);
    DatabaseTestCaseMockUtil::InsertData(db, stringInsert);
    cTable->SetDb(db);
    eTable->SetDb(db);
    sTable->SetDb(db);
    HcclRepoMock hcclRepoMock;
    hcclRepoMock.SetMock(std::move(cTable), std::move(eTable), std::move(sTable));
    SliceQuery query;
    CompeteSliceDomain slice;
    query.sliceId = "1";
    const uint64_t trackId = TrackInfoManager::Instance().GetTrackId("hhh", "ppp", "379group");
    query.trackId = trackId;
    query.rankId = "hhh";
    bool result = hcclRepoMock.QuerySliceDetailInfo(query, slice);
    EXPECT_EQ(result, true);
    EXPECT_TRUE(slice.isCommunicationGroup);
    EXPECT_EQ(slice.name, "mmmm");
    const uint64_t expectStart = 1718180919002130516;
    const uint64_t expectEnd = 1718180919038847310;
    EXPECT_EQ(slice.timestamp, expectStart);
    EXPECT_EQ(slice.endTime, expectEnd);
    EXPECT_EQ(slice.args,
        "{\"connectionId\":\"7429\",\"dataType\":\"INT16\",\"algType\":\"aaaa\",\"count\":\"5\","
        "\"relay\":\"yes\",\"retry\":\"no\"}");
}

/* *
 * 测试查询group泳道详情,算子不存在
 */
TEST_F(HcclRepoTest, TestGroupQueryGroupSliceDetailInfoWhenSliceNotExistThenRetuenFalse) {
    HcclRepo hcclRepoMock;
    SliceQuery query;
    CompeteSliceDomain slice;
    query.sliceId = "1|&$\n";
    const uint64_t trackId = TrackInfoManager::Instance().GetTrackId("hhh", "ppp", "379group");
    query.trackId = trackId;
    query.rankId = "hhh";
    bool result = hcclRepoMock.QuerySliceDetailInfo(query, slice);
    EXPECT_EQ(result, false);
}

/**
 * 测试查询plane泳道详情,算子不存在
 */
TEST_F(HcclRepoTest, TestPlaneQueryGroupSliceDetailInfoWhenSliceNotExistThenRetuenFalse) {
    HcclRepo hcclRepoMock;
    SliceQuery query;
    CompeteSliceDomain slice;
    query.sliceId = "1|&$";
    const uint64_t trackId = TrackInfoManager::Instance().GetTrackId("hhh", "ppp", "1669");
    query.trackId = trackId;
    query.rankId = "hhh";
    bool result = hcclRepoMock.QuerySliceDetailInfo(query, slice);
    EXPECT_EQ(result, false);
}

/**
 * 测试查询hccl泳道详情,泳道不存在
 */
TEST_F(HcclRepoTest, TestHcclQueryGroupSliceDetailInfoWhenSliceNotExistThenRetuenFalse) {
    HcclRepo hcclRepoMock;
    SliceQuery query;
    CompeteSliceDomain slice;
    query.sliceId = "1";
    query.trackId = 0;
    query.rankId = "hhh";
    bool result = hcclRepoMock.QuerySliceDetailInfo(query, slice);
    EXPECT_EQ(result, false);
}

/**
 * 测试查询plane泳道详情
 */
TEST_F(HcclRepoTest, TestPlaneQueryGroupSliceDetailInfo) {
    class HcclRepoMock : public HcclRepo {
      public:
        void SetMock(HcclDependency &dependency) {
            taskTable = std::move(dependency.taskTableMock);
            commucationTaskInfoTable = std::move(dependency.commucationTaskInfoTableMock);
            stringIdsTable = std::move(dependency.stringIdsTableMock);
            enumHcclDataTypeTable = std::move(dependency.enumHcclDataTypeTableMock);
            enumHcclRdmaTypeTable = std::move(dependency.enumHcclRdmaTypeTableMock);
            enumHcclLinkTypeTable = std::move(dependency.enumHcclLinkTypeTableMock);
            enumHcclTransportTypeTable = std::move(dependency.enumHcclTransportTypeTableMock);
        }
    };
    HcclDependency dependency;
    TestPlaneQueryGroupSliceDetailInfoPrepare(dependency);
    HcclRepoMock hcclRepoMock;
    hcclRepoMock.SetMock(dependency);
    SliceQuery query;
    CompeteSliceDomain slice;
    query.sliceId = "1";
    const uint64_t trackId = TrackInfoManager::Instance().GetTrackId("hhh", "hccl", "1669");
    query.trackId = trackId;
    query.rankId = "hhh";
    bool result = hcclRepoMock.QuerySliceDetailInfo(query, slice);
    EXPECT_EQ(result, true);
    EXPECT_FALSE(slice.isCommunicationGroup);
    EXPECT_EQ(slice.name, "kkkk");
    const uint64_t expectStart = 1718180918997464923;
    const uint64_t expectEnd = 1718180918997464923;
    EXPECT_EQ(slice.timestamp, expectStart);
    EXPECT_EQ(slice.endTime, expectEnd);
    const std::string expectArgs =
        "{\"notifyId\":\"9223372036854775807\",\"streamId\":\"16\",\"taskId\":\"3730\","
        "\"contextId\":\"4294967295\",\"taskType\":"
        "\"kkkk\",\"srcRank\":\"1\",\"dstRank\":\"2\",\"transportType\":\"LOCAL\",\"size(Byte)\":\"40\",\"dataType\":"
        "\"INT16\","
        "\"linkType\":\"PCIE\",\"bandwidth(GB/s)\":\"12.35\",\"rdmaType\":\"RDMA_SEND_OP\"}";
    EXPECT_EQ(slice.args, expectArgs);
}

/**
 * 测试查询plane泳道详情，兜底结果存在多条候选时标记详情字段不确定
 */
TEST_F(HcclRepoTest, TestPlaneQueryGroupSliceDetailInfoMarksMultipleFallbackCandidatesAmbiguous) {
    class HcclRepoMock : public HcclRepo {
      public:
        void SetMock(HcclDependency &dependency) {
            taskTable = std::move(dependency.taskTableMock);
            commucationTaskInfoTable = std::move(dependency.commucationTaskInfoTableMock);
            stringIdsTable = std::move(dependency.stringIdsTableMock);
            enumHcclDataTypeTable = std::move(dependency.enumHcclDataTypeTableMock);
            enumHcclRdmaTypeTable = std::move(dependency.enumHcclRdmaTypeTableMock);
            enumHcclLinkTypeTable = std::move(dependency.enumHcclLinkTypeTableMock);
            enumHcclTransportTypeTable = std::move(dependency.enumHcclTransportTypeTableMock);
        }
    };
    HcclDependency dependency;
    TestPlaneQueryGroupSliceDetailInfoPrepare(dependency, true);
    HcclRepoMock hcclRepoMock;
    hcclRepoMock.SetMock(dependency);
    SliceQuery query;
    CompeteSliceDomain slice;
    query.sliceId = "1";
    query.trackId = TrackInfoManager::Instance().GetTrackId("hhh", "hccl", "1669");
    query.rankId = "hhh";

    const bool result = hcclRepoMock.QuerySliceDetailInfo(query, slice);

    EXPECT_TRUE(result);
    EXPECT_FALSE(slice.isCommunicationGroup);
    Dic::document_t args;
    args.Parse(slice.args.c_str());
    ASSERT_FALSE(args.HasParseError());
    for (const auto *key : {"notifyId", "srcRank", "dstRank", "streamId", "taskId", "contextId"}) {
        ASSERT_TRUE(args.HasMember(key)) << key;
        ASSERT_TRUE(args[key].IsString()) << key;
    }
    EXPECT_STREQ(args["notifyId"].GetString(), "9223372036854775807");
    EXPECT_STREQ(args["srcRank"].GetString(), "1");
    EXPECT_STREQ(args["dstRank"].GetString(), "2");
    EXPECT_STREQ(args["streamId"].GetString(), "16");
    EXPECT_STREQ(args["taskId"].GetString(), "3730");
    EXPECT_STREQ(args["contextId"].GetString(), "4294967295");
    EXPECT_NE(slice.args.find("\"_ambiguousKeys\":[\"notifyId\",\"taskType\",\"srcRank\",\"dstRank\","
                              "\"transportType\",\"size(Byte)\",\"dataType\",\"linkType\","
                              "\"bandwidth(GB/s)\",\"rdmaType\"]"),
        std::string::npos);
}

TEST_F(HcclRepoTest, TestPlaneQueryGroupSliceDetailInfoWithGroupInfo) {
    class HcclRepoMock : public HcclRepo {
      public:
        void SetMock(HcclDependency &dependency) {
            taskTable = std::move(dependency.taskTableMock);
            commucationTaskInfoTable = std::move(dependency.commucationTaskInfoTableMock);
            stringIdsTable = std::move(dependency.stringIdsTableMock);
            enumHcclDataTypeTable = std::move(dependency.enumHcclDataTypeTableMock);
            enumHcclRdmaTypeTable = std::move(dependency.enumHcclRdmaTypeTableMock);
            enumHcclLinkTypeTable = std::move(dependency.enumHcclLinkTypeTableMock);
            enumHcclTransportTypeTable = std::move(dependency.enumHcclTransportTypeTableMock);
        }
    };
    HcclDependency dependency;
    TestPlaneQueryGroupSliceDetailInfoPrepare(dependency);
    HcclRepoMock hcclRepoMock;
    hcclRepoMock.SetMock(dependency);
    TestMockGroupInfoCache();
    SliceQuery query;
    CompeteSliceDomain slice;
    query.sliceId = "1";
    const uint64_t trackId = TrackInfoManager::Instance().GetTrackId("hhh", "hccl", "1669");
    query.trackId = trackId;
    query.rankId = "hhh";
    bool result = hcclRepoMock.QuerySliceDetailInfo(query, slice);
    EXPECT_EQ(result, true);
    EXPECT_EQ(slice.name, "kkkk");
    const uint64_t expectStart = 1718180918997464923;
    const uint64_t expectEnd = 1718180918997464923;
    EXPECT_EQ(slice.timestamp, expectStart);
    EXPECT_EQ(slice.endTime, expectEnd);
    const std::string expectArgs =
        "{\"notifyId\":\"9223372036854775807\",\"streamId\":\"16\",\"taskId\":\"3730\","
        "\"contextId\":\"4294967295\",\"taskType\":"
        "\"kkkk\",\"srcRank\":\"1\",\"dstRank\":\"2\",\"globalSrcRank\":\"5\",\"globalDstRank\":\"6\","
        "\"transportType\":\"LOCAL\",\"size(Byte)\":\"40\",\"dataType\":"
        "\"INT16\",\"linkType\":\"PCIE\",\"bandwidth(GB/s)\":\"12.35\",\"rdmaType\":\"RDMA_SEND_OP\"}";
    EXPECT_EQ(slice.args, expectArgs);
    MetaDataCacheManager::Instance().Clear();
}

namespace {
class CountingTaskTable : public TaskTable {
  public:
    using TaskTable::ExcuteQuery;
    explicit CountingTaskTable(size_t &count) : count(count) {}
    void ExcuteQuery(const std::string &fileId, std::vector<TaskPO> &result) override {
        ++count;
        TaskTable::ExcuteQuery(fileId, result);
    }

  private:
    size_t &count;
};

class PlaneBatchQueryTest : public Dic::Module::Timeline::Test::TimelineMemoryDatabaseTestBase,
                            public ::testing::WithParamInterface<size_t> {};
}

// plane 关联的 globalTaskId 超过 30000 个时分批查询，结果完整、按 TASK 行号有序且不重复。
TEST_P(PlaneBatchQueryTest, QueryPlaneTasksInBatches) {
    const size_t count = GetParam();
    // TASK 按 globalTaskId 倒序插入，使批次顺序与行号顺序相反；每个 globalTaskId 对应两条通信详情。
    const std::string sql =
        "DROP TABLE COMMUNICATION_TASK_INFO;"
        "CREATE TABLE COMMUNICATION_TASK_INFO(globalTaskId INTEGER, groupName INTEGER, planeId INTEGER);"
        "WITH RECURSIVE ids(n) AS (SELECT 1 WHERE " +
        std::to_string(count) + " > 0 UNION ALL SELECT n + 1 FROM ids WHERE n < " + std::to_string(count) +
        ") INSERT INTO TASK(startNs, endNs, deviceId, globalTaskId) SELECT n, n + 1, 0, " + std::to_string(count + 1) +
        " - n FROM ids;"
        "INSERT INTO COMMUNICATION_TASK_INFO SELECT globalTaskId, 7, 8 FROM TASK;"
        "INSERT INTO COMMUNICATION_TASK_INFO SELECT globalTaskId, 7, 8 FROM TASK;";
    ASSERT_TRUE(database->ExecSql(sql));
    TrackInfoManager::Instance().UpdateDeviceMap(rank, {{rank, "0"}});
    size_t queryCount = 0;
    HcclRepo repo;
    repo.SetTaskTable(std::make_unique<CountingTaskTable>(queryCount));
    SliceQuery query;
    query.trackId = TrackInfoManager::Instance().GetTrackId(rank, "hccl", "7_8");
    query.endTime = count + 1;
    std::vector<SliceDomain> slices;
    repo.QuerySimpleSliceWithOutNameByTrackId(query, slices);
    const size_t maxTaskIdsPerQuery = 30000;
    EXPECT_EQ(queryCount, std::max(size_t{1}, (count + maxTaskIdsPerQuery - 1) / maxTaskIdsPerQuery));
    ASSERT_EQ(slices.size(), count);
    for (size_t i = 0; i < slices.size(); ++i) {
        EXPECT_EQ(slices[i].id, i + 1);
    }
    if (count == 0) {
        return;
    }
    // 重复 TASK 不应被候选去重丢弃；每批保留设备及带偏移的时间边界过滤。
    ASSERT_TRUE(database->ExecSql("UPDATE TASK SET startNs=startNs+100,endNs=endNs+100;"
                                  "INSERT INTO TASK(startNs,endNs,deviceId,globalTaskId) VALUES(101,102,1," +
        std::to_string(count) + "),(99,100,0," + std::to_string(std::min(size_t{30001}, count)) + "),(" +
        std::to_string(count + 102) + "," + std::to_string(count + 103) + ",0,1),(" + std::to_string(count + 101) +
        "," + std::to_string(count + 102) + ",0,1);"));
    query.minTimestamp = 100;
    queryCount = 0;
    slices.clear();
    repo.QuerySimpleSliceWithOutNameByTrackId(query, slices);
    EXPECT_EQ(queryCount, (count + maxTaskIdsPerQuery - 1) / maxTaskIdsPerQuery);
    ASSERT_EQ(slices.size(), count + 1);
    for (size_t i = 0; i < count; ++i) {
        EXPECT_EQ(slices[i].id, i + 1);
        EXPECT_EQ(slices[i].timestamp, i + 101);
        EXPECT_EQ(slices[i].endTime, i + 102);
    }
    EXPECT_EQ(slices.back().id, count + 4);
    HcclRepo native;
    std::vector<SliceDomain> direct;
    native.QuerySimpleSliceWithOutNameByTrackId(query, direct);
    ASSERT_EQ(direct.size(), slices.size());
    for (size_t i = 0; i < slices.size(); ++i) {
        ASSERT_EQ(direct[i].id, slices[i].id);
        ASSERT_EQ(direct[i].timestamp, slices[i].timestamp);
        ASSERT_EQ(direct[i].endTime, slices[i].endTime);
    }
}

INSTANTIATE_TEST_SUITE_P(PlaneIdBoundaries, PlaneBatchQueryTest, ::testing::Values(0, 2, 30000, 30001, 80001));

using PlaneDetailCompatibilityTest = Dic::Module::Timeline::Test::TimelineMemoryDatabaseTestBase;

// 旧采集数据缺少可选带宽列和类型字典项时，保留真实详情；缺表、缺必需列仍失败。
TEST_F(PlaneDetailCompatibilityTest, MissingOptionalFieldsPreserveDetailsAndQueryErrors) {
    ASSERT_TRUE(database->ExecSql(
        "ALTER TABLE TASK ADD COLUMN taskId INTEGER; ALTER TABLE TASK ADD COLUMN contextId INTEGER;"
        "INSERT INTO TASK(startNs,endNs,deviceId,globalTaskId,streamId,taskId,contextId) VALUES(100,200,0,1,999,7,3);"
        "DROP TABLE COMMUNICATION_TASK_INFO;"
        "CREATE TABLE COMMUNICATION_TASK_INFO(globalTaskId INTEGER,taskType INTEGER,srcRank INTEGER,"
        "dstRank INTEGER,transportType INTEGER,size INTEGER,dataType INTEGER,linkType INTEGER,"
        "rdmaType INTEGER,groupName INTEGER,notifyId INTEGER);"
        "INSERT INTO COMMUNICATION_TASK_INFO VALUES(1,0,1,2,0,1024,0,0,0,7,NULL);"));
    TrackInfoManager::Instance().UpdateDeviceMap(rank, {{rank, "0"}});
    HcclRepo repo;
    SliceQuery query;
    query.rankId = rank;
    query.sliceId = "1";
    query.trackId = TrackInfoManager::Instance().GetTrackId(rank, "hccl", "7_8");
    CompeteSliceDomain slice;
    ASSERT_TRUE(repo.QuerySliceDetailInfo(query, slice));
    EXPECT_EQ(slice.name, "0");
    EXPECT_NE(slice.args.find("\"streamId\":\"999\""), std::string::npos);
    EXPECT_NE(slice.args.find("\"size(Byte)\":\"1024\""), std::string::npos);
    EXPECT_NE(slice.args.find("\"bandwidth(GB/s)\":\"\""), std::string::npos);
    EXPECT_NE(slice.args.find("\"notifyId\":\"0\""), std::string::npos);
    ASSERT_TRUE(database->ExecSql("UPDATE COMMUNICATION_TASK_INFO SET notifyId=8590131252;"));
    ASSERT_TRUE(repo.QuerySliceDetailInfo(query, slice));
    EXPECT_NE(slice.args.find("\"notifyId\":\"8590131252\""), std::string::npos);
    ASSERT_TRUE(database->ExecSql("INSERT INTO STRING_IDS VALUES(0,'');"));
    ASSERT_TRUE(repo.QuerySliceDetailInfo(query, slice));
    EXPECT_TRUE(slice.name.empty());
    ASSERT_TRUE(database->ExecSql("DROP TABLE STRING_IDS; CREATE TABLE STRING_IDS(id INTEGER);"));
    EXPECT_FALSE(repo.QuerySliceDetailInfo(query, slice));
    ASSERT_TRUE(database->ExecSql("DROP TABLE STRING_IDS;"));
    EXPECT_FALSE(repo.QuerySliceDetailInfo(query, slice));
    ASSERT_TRUE(database->ExecSql("CREATE TABLE STRING_IDS(id INTEGER,value TEXT);"
                                  "ALTER TABLE COMMUNICATION_TASK_INFO DROP COLUMN size;"));
    EXPECT_FALSE(repo.QuerySliceDetailInfo(query, slice));
}

namespace {
class HcclNotifyIdTest : public PlaneDetailCompatibilityTest, public ::testing::WithParamInterface<bool> {
  protected:
    void SetUp() override {
        TimelineMemoryDatabaseTestBase::SetUp();
        ASSERT_NE(database, nullptr);
        ASSERT_TRUE(database->ExecSql(
            "DROP TABLE TASK; DROP TABLE COMMUNICATION_TASK_INFO;"
            "CREATE TABLE TASK(startNs INTEGER,endNs INTEGER,deviceId INTEGER,globalTaskId INTEGER,"
            "taskType INTEGER,streamId INTEGER,taskId INTEGER,contextId INTEGER);"
            "CREATE TABLE COMMUNICATION_TASK_INFO(globalTaskId INTEGER,taskType INTEGER,notifyId INTEGER,"
            "srcRank INTEGER,dstRank INTEGER,transportType INTEGER,size INTEGER,dataType INTEGER,"
            "linkType INTEGER,rdmaType INTEGER,groupName INTEGER);"
            "CREATE TABLE ENUM_HCCL_DATA_TYPE(id INTEGER,name TEXT);"
            "CREATE TABLE ENUM_HCCL_LINK_TYPE(id INTEGER,name TEXT);"
            "CREATE TABLE ENUM_HCCL_RDMA_TYPE(id INTEGER,name TEXT);"
            "CREATE TABLE ENUM_HCCL_TRANSPORT_TYPE(id INTEGER,name TEXT);"
            "INSERT INTO STRING_IDS VALUES(10,'Notify_Wait'),(7,'group');"
            "INSERT INTO TASK VALUES(100,200,0,1,10,41,5025,3);"
            "INSERT INTO COMMUNICATION_TASK_INFO VALUES(1,10,0,2,3,0,0,0,0,0,7);"));
        if (GetParam()) {
            ASSERT_TRUE(database->ExecSql("ALTER TABLE COMMUNICATION_TASK_INFO ADD COLUMN timestampNs INTEGER;"
                                          "UPDATE COMMUNICATION_TASK_INFO SET timestampNs=150;"));
        }
        TrackInfoManager::Instance().UpdateDeviceMap(rank, {{rank, "0"}});
        query.rankId = rank;
        query.sliceId = "1";
        query.trackId = TrackInfoManager::Instance().GetTrackId(rank, "hccl", "7_8");
    }

    void ExpectNotifyId(const std::string &expected, bool ambiguous = false, const std::string &contextId = "3") {
        HcclRepo repo;
        CompeteSliceDomain detail;
        ASSERT_TRUE(repo.QuerySliceDetailInfo(query, detail));
        EXPECT_EQ(detail.name, "Notify_Wait");
        EXPECT_FALSE(detail.isCommunicationGroup);
        Dic::document_t args;
        args.Parse(detail.args.c_str());
        ASSERT_FALSE(args.HasParseError());
        for (const auto *key : {"notifyId", "streamId", "taskId", "contextId"}) {
            ASSERT_TRUE(args.HasMember(key)) << key;
            ASSERT_TRUE(args[key].IsString()) << key;
        }
        EXPECT_EQ(std::string(args["notifyId"].GetString()), expected);
        EXPECT_STREQ(args["streamId"].GetString(), "41");
        EXPECT_STREQ(args["taskId"].GetString(), "5025");
        EXPECT_EQ(std::string(args["contextId"].GetString()), contextId);
        EXPECT_EQ(args.HasMember("_ambiguousKeys"), ambiguous);
    }

    SliceQuery query;
};
}

// SQLite INTEGER cannot store uint64 above INT64_MAX: oversized literals become REAL.
// Verify the existing safe conversion contract, rather than expecting unavailable original bits.
TEST_P(HcclNotifyIdTest, ReadsStoredValuesWithoutOverflow) {
    struct Case {
        std::string sqlValue;
        std::string storageType;
        std::string expected;
    };
    const std::vector<Case> cases = {
        {"0", "integer", "0"},
        {"8590131252", "integer", "8590131252"},
        {"9007199254740993", "integer", "9007199254740993"},
        {"9223372036854775807", "integer", "9223372036854775807"},
        {"9223372036854775808", "real", "9223372036854775807"},
        {"18446744073709551615", "real", "9223372036854775807"},
        {"'18446744073709551615'", "real", "9223372036854775807"},
        {"18446744073709551616", "real", "9223372036854775807"},
        {"1e300", "real", "9223372036854775807"},
        {"-1", "integer", "0"},
        {"-9223372036854775808", "integer", "0"},
        {"-1e300", "real", "0"},
        {"NULL", "null", "0"},
    };
    for (const auto &item : cases) {
        SCOPED_TRACE(item.sqlValue);
        ASSERT_TRUE(database->ExecSql("UPDATE COMMUNICATION_TASK_INFO SET notifyId=" + item.sqlValue));
        auto stmt =
            database->CreatPreparedStatement("SELECT typeof(notifyId) AS storageType FROM COMMUNICATION_TASK_INFO");
        ASSERT_NE(stmt, nullptr);
        auto result = stmt->ExecuteQuery();
        ASSERT_NE(result, nullptr);
        ASSERT_TRUE(result->Next());
        ASSERT_EQ(result->GetString("storageType"), item.storageType);
        ExpectNotifyId(item.expected);
    }
}

TEST_P(HcclNotifyIdTest, Uint64BindingSaturatesBeforeWritingSqliteInteger) {
    const uint64_t maxInt64 = static_cast<uint64_t>(std::numeric_limits<int64_t>::max());
    for (const uint64_t value : {maxInt64, maxInt64 + 1, std::numeric_limits<uint64_t>::max()}) {
        SCOPED_TRACE(value);
        auto stmt = database->CreatPreparedStatement("UPDATE COMMUNICATION_TASK_INFO SET notifyId=?");
        ASSERT_NE(stmt, nullptr);
        stmt->BindParams(value);
        ASSERT_TRUE(stmt->Execute());
        auto check =
            database->CreatPreparedStatement("SELECT typeof(notifyId) AS storageType FROM COMMUNICATION_TASK_INFO");
        ASSERT_NE(check, nullptr);
        auto result = check->ExecuteQuery();
        ASSERT_NE(result, nullptr);
        ASSERT_TRUE(result->Next());
        ASSERT_EQ(result->GetString("storageType"), "integer");
        ExpectNotifyId(std::to_string(maxInt64));
    }
}

TEST_P(HcclNotifyIdTest, PreservesNotifyIdForMatchedOrLegacyFallbackRow) {
    ASSERT_TRUE(database->ExecSql("UPDATE COMMUNICATION_TASK_INFO SET notifyId=8590131244;"
                                  "INSERT INTO TASK VALUES(300,400,0,1,10,41,5025,5);"));
    if (GetParam()) {
        // Reverse the detail row/time order: each TASK must get its own Notify ID, not the first row's ID.
        ASSERT_TRUE(database->ExecSql("UPDATE COMMUNICATION_TASK_INFO SET timestampNs=350;"
                                      "INSERT INTO COMMUNICATION_TASK_INFO VALUES(1,10,8590131252,"
                                      "2,0,0,0,0,0,0,7,150);"));
    } else {
        ASSERT_TRUE(database->ExecSql("INSERT INTO COMMUNICATION_TASK_INFO VALUES(1,10,8590131252,"
                                      "2,0,0,0,0,0,0,7);"));
    }
    ExpectNotifyId(GetParam() ? "8590131252" : "8590131244", !GetParam());
    query.sliceId = "2";
    ExpectNotifyId("8590131244", !GetParam(), "5");
}

INSTANTIATE_TEST_SUITE_P(CommunicationSchemas, HcclNotifyIdTest, ::testing::Bool());
