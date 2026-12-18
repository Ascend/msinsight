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

#if defined(__linux__) || defined(__APPLE__)
#include <sys/resource.h>
#endif
#include "pch.h"
#ifdef _WIN32
#include <shellapi.h>
#endif
#include "ParamsParser.h"
#include "WsServer.h"
#include "SocketUtil.h"
#include "PythonUtil.h"
#include <algorithm>
#include <iostream>

using namespace std;
using namespace Dic;
using namespace Dic::Server;

namespace Dic {
void SetResourceLimitForServer() {
#if defined(__linux__) || defined(__APPLE__)
    struct rlimit oldResourceLimit;
    if (getrlimit(RLIMIT_NOFILE, &oldResourceLimit) == -1) {
        ServerLog::Error("Failed to execute getrlimit command.");
        return;
    }
    struct rlimit newResourceLimit;
    const int two = 2;
    newResourceLimit.rlim_cur = oldResourceLimit.rlim_max / two;
    newResourceLimit.rlim_max = oldResourceLimit.rlim_max;
    if (setrlimit(RLIMIT_NOFILE, &newResourceLimit) == -1) {
        const int defaultMaxFilesPerProc = 10240;
        newResourceLimit.rlim_cur = defaultMaxFilesPerProc;
        if (setrlimit(RLIMIT_NOFILE, &newResourceLimit) == -1) {
            ServerLog::Error("Failed to execute setrlimit command.");
            return;
        }
        ServerLog::Info("Set the soft limit of file descriptors to 10240 successfully.");
        return;
    }
    ServerLog::Info("Set the soft limit of file descriptors to the hard limit / 2 successfully.");
    return;
#endif
}

void PrintAvailablePort(int startPort) {
    int port = startPort;
    const int scanRange = 100;
    while (port < startPort + scanRange) {
        if (SocketUtil::PortIsUsed(port)) {
            port++;
        } else {
            std::cout << "Available port: " << port << std::endl;
            return;
        }
    }
    std::cout << "[Error] Can't find port between " << startPort << " and " << port << std::endl;
}

void ParamsOptionInfo() {
    const ParamsOption &option = ParamsParser::Instance().GetOption();
    const int mbSize = 1024 * 1024;
    ServerLog::Info("Server Log Path: ", option.logPath);
    ServerLog::Info("Server Log Max Size: ", option.logSize / mbSize, "MB");
    ServerLog::Info("Server Log Level: ", option.logLevel);
    ServerLog::Info("Strict Mode: ", option.strictMode);
}

void StartServer(const ParamsOption &option) {
    ServerLog::Info("=============================== Server Start ===============================");
    WsServer server(option.host, option.wsPort, option.strictMode);
    server.Start();
    const int checkInterval = 1000;
    while (server.IsStart()) {
        std::this_thread::sleep_for(std::chrono::milliseconds(checkInterval));
    }
}
} // end of namespace Dic

int main(int argc, const char *argv[]) {
    std::vector<std::string> args;
#ifdef _WIN32
    int wideArgc = 0;
    LPWSTR *wideArgs = CommandLineToArgvW(GetCommandLineW(), &wideArgc);
    if (wideArgs == nullptr) {
        std::cerr << "Failed to read Windows command line." << std::endl;
        return -1;
    }
    for (int i = 0; i < wideArgc; ++i) {
        std::string argument = StringUtil::WString2String(wideArgs[i]);
        if (wideArgs[i][0] != L'\0' && argument.empty()) {
            LocalFree(wideArgs);
            std::cerr << "Invalid UTF-16 in Windows command line." << std::endl;
            return -1;
        }
        args.emplace_back(std::move(argument));
    }
    LocalFree(wideArgs);
#else
    for (int i = 0; i < argc; i++) {
        args.emplace_back(std::string(argv[i]));
    }
#endif
    const ParamsOption &option = ParamsParser::Instance().GetOption();
    if (!ParamsParser::Instance().Parse(args)) {
        // Parsing can fail before --checkPython is reached. Probe errors must not create a log file.
        if (std::find(args.cbegin(), args.cend(), "--checkPython") != args.cend()) {
            std::cerr << ParamsParser::Instance().GetError() << std::endl;
        } else {
            ServerLog::Initialize(option.logPath, option.logSize, option.logLevel, "");
            ServerLog::Error(ParamsParser::Instance().GetError());
        }
        return -1;
    }
    if (option.scanPort > 0) {
        PrintAvailablePort(option.scanPort);
        return 0;
    }
    if (option.checkPython) {
        const auto python = PythonUtil::GetPythonCommand();
        if (python.empty()) {
            std::cerr << "Python runtime check failed: no interpreter was resolved." << std::endl;
            return 1;
        }
        const int result = PythonUtil::ExecuteCommand(
            python, {"-I", "-B", "-c", "import ctypes, pickle, sqlite3, ssl; print('Bundled Python runtime OK')"},
            std::nullopt);
        if (result != 0) {
            std::cerr << "Python runtime check failed for interpreter " << python << " (status: " << result << ")."
                      << std::endl;
        }
        return result;
    }

    ServerLog::Initialize(option.logPath, option.logSize, option.logLevel, to_string(option.wsPort));
    ParamsOptionInfo();
    SetResourceLimitForServer();
    StartServer(option);
    return 0;
}
