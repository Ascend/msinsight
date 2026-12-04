# -------------------------------------------------------------------------
# This file is part of the MindStudio project.
# Copyright (c) 2026 Huawei Technologies Co.,Ltd.
#
# MindStudio is licensed under Mulan PSL v2.
# You can use this software according to the terms and conditions of the Mulan PSL v2.
# You may obtain a copy of Mulan PSL v2 at:
#
#          http://license.coscl.org.cn/MulanPSL2
#
# THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
# EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
# MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
# See the Mulan PSL v2 for more details.
# -------------------------------------------------------------------------

"""按调用栈去重文本；身份缓存保留帧引用，防止对象回收后 id 复用。"""

import hashlib
from collections import OrderedDict


class CallstackWriter:
    MAX_IDENTITIES = 1024

    def __init__(self, connection):
        self.connection = connection
        connection.execute("CREATE TABLE callstack (id INTEGER PRIMARY KEY, callstack TEXT NOT NULL)")
        # 全文仅落盘；摘要索引使用 SQLite 临时文件，避免高基数长栈常驻 Python 堆。
        connection.execute("PRAGMA temp_store=FILE")
        connection.execute("CREATE TEMP TABLE callstack_lookup (digest BLOB, id INTEGER)")
        connection.execute("CREATE INDEX callstack_lookup_digest ON callstack_lookup(digest)")
        self.containers = OrderedDict()
        self.next_id = 0

    def intern(self, event):
        frames = event._raw_frames if event._raw_frames is not None else event.frames
        key = tuple(map(id, frames))
        cached = self.containers.get(key)
        if cached is not None:
            self.containers.move_to_end(key)
            return cached[1]
        # 同一组帧只格式化一次；不同帧容器仍通过完整文本消除重复。
        text = event.get_callstack()
        digest = hashlib.sha256(text.encode("utf-8")).digest()
        # 摘要只用于索引，完整文本相等才允许复用，不能把哈希碰撞当成同一个栈。
        row = self.connection.execute(
            "SELECT c.id FROM callstack_lookup l JOIN callstack c ON c.id=l.id "
            "WHERE l.digest=? AND c.callstack=? LIMIT 1",
            (digest, text),
        ).fetchone()
        if row is None:
            stack_id = self.next_id
            self.next_id += 1
            self.connection.execute("INSERT INTO callstack VALUES (?,?)", (stack_id, text))
            self.connection.execute("INSERT INTO callstack_lookup VALUES (?,?)", (digest, stack_id))
        else:
            stack_id = row[0]
        self.containers[key] = (tuple(frames), stack_id)
        if len(self.containers) > self.MAX_IDENTITIES:
            self.containers.popitem(last=False)
        return stack_id
