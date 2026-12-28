#!/usr/bin/env python
# -*- coding: UTF-8 -*-
#
"""
-------------------------------------------------------------------------
This file is part of the MindStudio project.
Copyright (c) 2025 Huawei Technologies Co.,Ltd.

MindStudio is licensed under Mulan PSL v2.
You can use this software according to the terms and conditions of the Mulan PSL v2.
You may obtain a copy of Mulan PSL v2 at:

         http://license.coscl.org.cn/MulanPSL2

THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
See the Mulan PSL v2 for more details.
-------------------------------------------------------------------------
"""

# run server performance test script
import csv
import logging
import os
import platform
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.realpath(__file__))))
from email_sender import ReadEmailConfigException, read_email_config
from performance.email_sender import EmailSender, PerformanceResult

PROJECT_PATH = os.path.dirname(os.path.dirname(os.path.dirname(os.path.realpath(__file__))))


class Const:
    WINDOWS_OS = 'Windows'
    MAC_OS = 'Darwin'
    LINUX_OS = 'Linux'
    ASCEND_INSIGHT_DIR = 'Ascend-Insight'
    TEST_DIR = 'test'
    PERFORMANCE_DIR = 'performance'
    SERVER_DIR = 'server'
    TEST_SCRIPT = 'server_perf_test.py'
    OUTPUT_PATH = os.path.join(PROJECT_PATH, SERVER_DIR, 'output')
    TEST_PATH = os.path.join(PROJECT_PATH, TEST_DIR, PERFORMANCE_DIR)
    GIT = 'git.exe' if platform.system() == WINDOWS_OS else 'git'
    PYTHON = 'python' if platform.system() == WINDOWS_OS else 'python3'
    RESULT_FILE_HEADER = ['No.', 'Module', 'CaseName', 'Result', 'Baseline(ms)', 'Real Time(ms)']


def exec_command(cmd, workspace):
    logging.info('Execute %s in the %s', cmd, workspace)
    with subprocess.Popen(cmd, cwd=workspace, stdout=subprocess.PIPE) as proc:
        for line in iter(proc.stdout.readline, b''):
            logging.info(line.decode('utf-8').strip())
        try:
            proc.communicate(timeout=6000)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.communicate()
            logging.error('Command timed out: %s', cmd)
            return 1
        return proc.returncode


def send_email():
    result_file = ''
    workspace = ''
    if not os.path.exists(Const.OUTPUT_PATH) or len(os.listdir(Const.OUTPUT_PATH)) < 1:
        return 1
    for file in os.listdir(Const.OUTPUT_PATH):
        if os.path.isdir(os.path.join(Const.OUTPUT_PATH, file)):
            workspace = os.path.join(Const.OUTPUT_PATH, file, 'bin')
    if len(workspace) == 0 or not os.path.exists(workspace):
        logging.error('Can\'t find workspace.')
        return 1
    for file in os.listdir(workspace):
        if file.startswith('performance_test') and file.endswith('.csv'):
            result_file = os.path.join(workspace, file)
            break
    if not result_file:
        logging.error('Can\'t find result file.')
        return 1

    try:
        config_file = os.path.join(os.path.expanduser('~'), '.email_config')
        config = read_email_config(config_file)
        email_sender = EmailSender(config)
        results_list = []
        with open(result_file, newline='', encoding='utf-8') as csvfile:
            reader = csv.reader(csvfile, delimiter=',', quotechar='"')
            header = next(reader)
            if header != Const.RESULT_FILE_HEADER:
                logging.error('The result file is not correct.')
                return 1
            for row in reader:
                one = PerformanceResult(row[0], row[1], row[2], row[3], row[4], row[5])
                results_list.append(one)
        content = email_sender.generate_email_content(results_list)
        email_sender.send(content.get('subject'), content.get('html_content'), '', config.receivers, [])
        return 0
    except ReadEmailConfigException as e:
        logging.error(e.msg or 'Failed to get email config.')
        return 1


def main():
    logging.basicConfig(level=logging.INFO)

    # 拉起运行脚本
    result = exec_command([Const.PYTHON, Const.TEST_SCRIPT], Const.TEST_PATH)
    if result != 0:
        logging.error('Failed to run server performance test.')
        return 1

    result = send_email()
    if result != 0:
        logging.error('Failed to send email.')
    return 0


if __name__ == "__main__":
    sys.exit(main())
