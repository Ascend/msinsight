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
#include "MetaDataParser.h"
#include "FileUtil.h"

using namespace Dic::Module;
using namespace Dic::Module::Timeline;
class MetaDataParserTest : public ::testing::Test {
  protected:
    std::string filePath;
    void SetUp() override {
        std::string currPath = Dic::FileUtil::GetCurrPath();
        int index = currPath.find("server");
        currPath = currPath.substr(0, index);
        filePath = Dic::FileUtil::SplicePath(
            currPath, "server", "src", "test", "test_data", "metadata", "profiler_metadata.json");
    }
};

/**
 * 测试解析profiler_metadata文件成功
 */
TEST_F(MetaDataParserTest, TestParserParallelGroupInfoByFilePathReturnSuccess) {
    std::vector<ParallelGroupInfo> res = MetaDataParser::ParserParallelGroupInfoByFilePath(filePath);
    const int twentyOne = 21;
    EXPECT_EQ(res.size(), twentyOne);
}

/**
 * 测试解析parallel_group_info数据失败，文本内容为空
 */
TEST_F(MetaDataParserTest, TestParserParallelGroupInfoByTextFailWithEmptyText) {
    std::vector<ParallelGroupInfo> res = MetaDataParser::ParserParallelGroupInfoByText("");
    const int zero = 0;
    EXPECT_EQ(res.size(), zero);
}

/**
 * 测试解析parallel_group_info数据成功
 */
TEST_F(MetaDataParserTest, TestParserParallelGroupInfoByTextReturnSuccess) {
    std::string text = "{\"192.0.2.1%eth0_50000_0_1700000000000001\": {\"group_name\": \"default_group\", "
                       "\"group_rank\": 0, \"global_ranks\": [0, 1, 2, 3, 4, 5, 6, 7]}, "
                       "\"192.0.2.1%eth0_50000_0_1700000000000005\": {\"group_name\": \"dp\", "
                       "\"group_rank\": 0, \"global_ranks\": [0, 2]}, "
                       "\"192.0.2.1%eth0_50000_0_1700000000000006\": {\"group_name\": \"dp_cp\", "
                       "\"group_rank\": 0, \"global_ranks\": [0, 2]}, "
                       "\"192.0.2.1%eth0_50000_0_1700000000000007\": {\"group_name\": \"cp\", "
                       "\"group_rank\": 0, \"global_ranks\": [0]}, "
                       "\"192.0.2.1%eth0_50000_0_1700000000000008\": {\"group_name\": \"mp\", "
                       "\"group_rank\": 0, \"global_ranks\": [0, 1, 4, 5]}, "
                       "\"192.0.2.1%eth0_50000_0_1700000000000009\": {\"group_name\": "
                       "\"mp_exp\", \"group_rank\": 0, \"global_ranks\": [0, 1, 4, 5]}, "
                       "\"192.0.2.1%eth0_50000_0_1700000000000010\": "
                       "{\"group_name\": \"tp\", \"group_rank\": 0, \"global_ranks\": [0, 1]}}";
    std::vector<ParallelGroupInfo> res = MetaDataParser::ParserParallelGroupInfoByText(text);
    const int seven = 7;
    EXPECT_EQ(res.size(), seven);
}

/**
 * 测试解析profiler_metadata文件distributed_args
 */
TEST_F(MetaDataParserTest, TestParserDistributedArgsByFilePathReturnSuccess) {
    std::optional<DistributedArgs> args = MetaDataParser::ParserDistributedArgsByFilePath(filePath);
    const unsigned int two = 2;
    const unsigned int eight = 8;
    ASSERT_TRUE(args.has_value());
    EXPECT_EQ(args.value().config.tpSize, two);
    EXPECT_EQ(args.value().config.ppSize, two);
    EXPECT_EQ(args.value().config.dpSize, two);
    EXPECT_EQ(args.value().config.cpSize, 1);
    EXPECT_EQ(args.value().config.epSize, 1);
    EXPECT_EQ(args.value().worldSize, eight);
    EXPECT_TRUE(args.value().sequenceParallel);
}
