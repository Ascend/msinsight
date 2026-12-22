/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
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

#ifndef DIC_IMPORT_ARTIFACT_STORE_H
#define DIC_IMPORT_ARTIFACT_STORE_H

#include "Database.h"
#include <map>

namespace Dic::Module::Timeline {
// 原生 DB 的导入缓存独立存放，失效时回退到源查询。
class DbSidecar {
  public:
    static constexpr const char *SUFFIX = "_mindstudio_insight_cache.db";
    static bool Applies(Database &database);
    static bool Current(Database &database);
    static bool DerivedWrite(Database &database, const std::function<bool()> &work);
    static void BeforeClose(Database &database);
    static std::string Prefix(Database &database);
    static bool Publish(Database &database, const std::function<bool()> &write);
    static bool HasTable(Database &database, const std::string &table);
    static std::unique_ptr<SqlitePreparedStatement> Prepare(Database &database, const std::string &table,
        const std::string &sql, const std::vector<std::string> &parameters);
};

// 只缓存与会话无关的数据，不保存会话或卡标识。
// 仅用于不依赖等待时间、覆盖分析和连接分类的元数据查询。
class ImportArtifactStore {
  public:
    static std::unique_ptr<SqlitePreparedStatement> Prepare(Database &database, const std::string &name,
        const std::string &sql, const std::vector<std::string> &parameters = {});
    static bool InvalidateDepthIfChanged(Database &database);
    static bool AcknowledgeDepth(Database &database);
    static bool Reset(Database &database);
    static bool IsCurrent(Database &database);
    static bool CanReuseMonitorImport(Database &database);
    static void EnsureMonitorTaskIndex(Database &database);
    static bool CreateConnectionCategories(Database &database);
    struct TaskLane {
        int64_t device;
        int64_t stream;
        uint32_t maxDepth;
        int64_t model;
        bool uniform;
    };
    static bool PublishTaskLanes(Database &database, const std::vector<TaskLane> &lanes);
    static bool HasTaskLanes(Database &database, bool requireModels);
    struct HostLane {
        int kind;
        int64_t tid;
        int64_t type;
        uint32_t maxDepth;
    };
    static bool PublishHostLanes(Database &database, const std::vector<HostLane> &lanes);
    static bool HasHostLanes(Database &database);
    // 首次写入时在确认深度后发布，模型失效不触发深度重算。
    static bool PublishTextModelIds(
        Database &database, const std::string &fingerprint, const std::map<std::string, std::string> &models);
    static bool ReadTextModelIds(
        Database &database, const std::string &fingerprint, std::map<std::string, std::string> &models);

  private:
    static bool Ensure(Database &database);
};
}
#endif
