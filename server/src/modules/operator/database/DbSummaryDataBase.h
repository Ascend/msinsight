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

#ifndef PROFILER_SERVER_DBSUMMARYDATABASE_H
#define PROFILER_SERVER_DBSUMMARYDATABASE_H

#include <atomic>
#include <utility>
#include "VirtualSummaryDataBase.h"
#include "OperatorProtocolRequest.h"
#include "OperatorGroupConverter.h"

namespace Dic::Module::FullDb {
using namespace Dic::Protocol;
class DbSummaryDataBase : public Summary::VirtualSummaryDataBase {
  public:
    explicit DbSummaryDataBase(std::recursive_mutex &sqlMutex) : Summary::VirtualSummaryDataBase(sqlMutex) {};
    virtual ~DbSummaryDataBase() {};

    bool OpenDb(const std::string &dbPath, bool clearAllTable) override;
    bool QueryComputeOpDetail(
        Protocol::ComputeDetailParams params, std::vector<Protocol::ComputeDetail> &computeDetails) override;
    bool QueryTotalNumByAcceleratorCore(std::string name, int64_t &totalNum) override;
    bool QueryCommunicationOpDetail(
        Protocol::CommunicationDetailParams params, std::vector<Protocol::CommunicationDetail> &commDetails) override;
    bool QueryOperatorDurationInfo(Protocol::OperatorDurationReqParams &reqParams, Protocol::QueryType type,
        std::vector<Protocol::OperatorDurationRes> &data) override;
    bool QueryOperatorStatisticInfo(
        Protocol::OperatorStatisticReqParams &reqParams, Protocol::OperatorStatisticInfoResponse &response) override;
    bool QueryAllOperatorStatisticInfo(OperatorStatisticReqParams &reqParams,
        std::vector<Protocol::OperatorStatisticInfoRes> &res, const std::string &baselineName = "") override;
    bool QueryOperatorDetailInfo(
        Protocol::OperatorStatisticReqParams &reqParams, Protocol::OperatorDetailInfoResponse &response) override;
    bool QueryAllOperatorDetailInfo(Protocol::OperatorStatisticReqParams &reqParams,
        std::vector<Protocol::OperatorDetailInfoRes> &res, std::string &level,
        const std::string &baselineName = "") override;
    bool QueryOperatorMoreInfo(
        Protocol::OperatorMoreInfoReqParams &reqParams, Protocol::OperatorMoreInfoResponse &response) override;
    static void ParserEnd(const std::string &rankId, const std::string &fileId, bool result, const std::string &msg);
    static void Reset();

    template <typename Row, typename GetPmuData>
    static void ConvertPmuTimeColumnsToUs(const std::set<std::string> &rawHeaders,
        std::set<std::string> &displayHeaders, std::vector<Row> &rows, GetPmuData getPmuData) {
        displayHeaders.clear();
        for (const auto &rawHeader : rawHeaders) {
            const std::string displayHeader = GetPmuDisplayColumnName(rawHeader);
            displayHeaders.insert(displayHeader);
            if (displayHeader == rawHeader) {
                continue;
            }
            for (auto &row : rows) {
                auto &pmuData = getPmuData(row);
                auto it = pmuData.find(rawHeader);
                if (it == pmuData.end()) {
                    continue;
                }
                std::string displayValue = GetPmuDisplayValue(rawHeader, it->second);
                pmuData.erase(it);
                pmuData.emplace(displayHeader, std::move(displayValue));
            }
        }
    }

    bool QueryBandwidthContentionMatMulData(std::vector<BandwidthContentionMatMulInfo> &res) override;

  private:
    enum class TableCheckResult { AVAILABLE, MISSING, FAILED };

    static bool IsPmuTimeColumn(const std::string &columnName);
    static std::string GetPmuDisplayColumnName(const std::string &columnName);
    static std::string GetPmuDisplayValue(const std::string &columnName, const std::string &value);

    std::set<std::string> FetchPmuColumnNames();
    std::string GenerateQueryDetailSqlForOperator();
    std::string CreatPMUTmpTableSql(const std::set<std::string> &cols);
    std::string GetPMUTmpTableColSql(const std::set<std::string> &cols);
    bool QueryStatisticTotalNum(Protocol::OperatorStatisticReqParams &reqParams, int64_t &total);
    std::string GenerateQueryStatisticSql(Protocol::OperatorStatisticReqParams &reqParams);
    std::string GenStatSqlWithCommunication();
    std::string GenStatSqlWithDeviceId(const std::string group);
    std::string GenStatSql(const std::string group);
    std::string GenComputeSql(const Protocol::ComputeDetailParams &request);
    std::string GenerateQueryCategoryDurationSql(OperatorDurationReqParams &reqParams);
    static std::string GenerateQueryComputeUnitDurationSql(OperatorDurationReqParams &reqParams);
    bool QueryDetailTotalNum(OperatorStatisticReqParams &reqParams, int64_t &total);
    std::string GenerateAllQueryDetailSql(OperatorStatisticReqParams &reqParams);
    std::string GenerateQueryDetailSql(OperatorStatisticReqParams &reqParams);
    bool QueryMoreInfoTotalNum(OperatorMoreInfoReqParams &reqParams, int64_t &total);
    std::string GenerateQueryMoreInfoSql(OperatorMoreInfoReqParams &reqParams);
    std::string GetCommSql(const CommunicationDetailParams &request);
    TableCheckResult CheckOperatorTableExist(const std::string &group, const std::string &operation,
        const std::string &logContext, bool requireComputeTask = true);

    const uint32_t maxCategorySize = 50;

    void BindSqliteParam(sqlite3_stmt *stmt, OperatorMoreInfoReqParams &reqParams);
    std::string GenerateQueryCategoryDurationSqlForHCCL(
        const Dic::Protocol::OperatorGroupConverter::OperatorGroup &operatorGroup);
    std::string GenerateCommunicationSourceSql(bool filterTaskDevice = true) const;
    std::string &GenerateQueryMoreInfoSqlForHCCL(std::string &sql) const;
    std::string &GenerateQueryMoreInfoSqlForOther(std::string &sql);
    std::string &GenerateQueryDetailSqlForHCCL(std::string &sql) const;
    void GenerateMoreInfoTotalNumForOther(std::string &sql, OperatorGroupConverter::OperatorGroup opGroup) const;
    static void GenerateRangeQueryFiltersSql(
        std::vector<std::pair<std::string, std::vector<std::string>>> &rangeFilters, std::string &sql);
    std::vector<std::pair<std::string, std::vector<std::string>>> ConvertFiltersToRangeFilters(
        std::vector<std::pair<std::string, std::string>> &filters);
    template <typename T> void GenerateQueryFiltersSql(T &reqParams, std::string &sql);
    template <typename T> void BindQueryFilters(T &reqParams, sqlite3_stmt *stmt, int &index);
    static void BindIdList(const std::vector<std::pair<std::string, std::vector<std::string>>> &rangeFilters,
        sqlite3_stmt *stmt, int &index);
    bool GenerateQueryMoreInfoFilters(OperatorMoreInfoReqParams &reqParams, std::string &sql);
    bool ExecSqlGetDetailInfo(std::string sql, Protocol::OperatorStatisticReqParams &reqParams,
        std::vector<Protocol::OperatorDetailInfoRes> &res, const std::string &baselineName = "");
    bool ExecSqlGetStatisticInfo(std::string sql, Protocol::OperatorStatisticReqParams &reqParams,
        std::vector<Protocol::OperatorStatisticInfoRes> &res, const std::string &baselineName = "");
    bool AddCommunicationOpTableOpTypeIfNotExists();
    OperatorDetailInfoRes GetOperatorDetailRow(sqlite3_stmt *stmt, bool communicationOnly);
    std::string GetGroupNameByIdListStr(const std::string &idListStr);

    std::set<std::string> rawPmuColumns_;
    std::string blockNumColumnName;
    // Resolved by CheckOperatorTableExist for this database before generating and binding a query.
    std::atomic<bool> useCommunicationOpDeviceId_{false};
};

}
#endif // PROFILER_SERVER_DBSUMMARYDATABASE_H
