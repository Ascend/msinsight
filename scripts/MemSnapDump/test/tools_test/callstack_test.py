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

"""精确文本、事务边界与新旧解析格式的回归，不依赖 pickle 输入。"""

import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from base import TraceEntry
from tools.adaptors.database.callstack import CallstackWriter
from tools.adaptors.snapshot2db import DumpEventHooker, TruncatedBlockRegistry
from util.snapshot_cache import validate_member_structure


class CallstackTest(unittest.TestCase):
    def test_empty_raw_and_eager_frames_share_the_same_empty_stack(self):
        with closing(sqlite3.connect(":memory:")) as conn:
            writer = CallstackWriter(conn)
            raw = TraceEntry(action="alloc", _raw_frames=[])
            eager = TraceEntry(action="alloc")
            self.assertEqual(raw.get_callstack(), eager.get_callstack())
            self.assertEqual(writer.intern(raw), writer.intern(eager))
            self.assertEqual(conn.execute("SELECT count(*) FROM callstack").fetchone(), (1,))

    def test_interleaved_devices_commit_exactly_at_the_global_event_boundary(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "slice.db"
            hook = DumpEventHooker(str(path), [0, 1], TruncatedBlockRegistry())
            for index in range(50001):
                device = index % 2
                state = SimpleNamespace(device=device, total_allocated=8, total_activated=8, total_reserved=16)
                hook.pre_undo_event(TraceEntry(idx=index, action="alloc"), state)
                if index in (49998, 49999, 50000):
                    with closing(sqlite3.connect(path)) as observer:
                        counts = [
                            observer.execute(f"SELECT count(*) FROM trace_entry_{d}").fetchone()[0] for d in (0, 1)
                        ]
                    self.assertEqual(counts, [0, 0] if index == 49998 else [25000, 25000])
            hook.close(commit=False)

    def test_identity_cache_is_bounded_and_digest_collisions_are_exact(self):
        with closing(sqlite3.connect(":memory:")) as conn:
            writer = CallstackWriter(conn)
            writer.MAX_IDENTITIES = 2
            frames = [[{"filename": str(i), "line": i, "name": "f"}] for i in range(4)]
            with patch("tools.adaptors.database.callstack.hashlib.sha256") as digest:
                digest.return_value.digest.return_value = b"same digest"
                ids = [writer.intern(TraceEntry(action="alloc", _raw_frames=f)) for f in frames]
                self.assertEqual(ids, [0, 1, 2, 3])
                self.assertEqual(len(writer.containers), 2)
                # 身份缓存淘汰后仍精确复用落盘字典，不依赖摘要唯一性。
                self.assertEqual(writer.intern(TraceEntry(action="alloc", _raw_frames=frames[0])), 0)
            self.assertEqual(conn.execute("SELECT count(*) FROM callstack").fetchone(), (4,))

    def test_commit_boundary_is_complete_and_next_transaction_rolls_back(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "slice.db"
            hook = DumpEventHooker(str(path), [0], TruncatedBlockRegistry())
            state = SimpleNamespace(device=0, total_allocated=8, total_activated=8, total_reserved=16)
            frames = [{"filename": "first.py", "line": 1, "name": "f"}]
            for index in range(50000):
                hook.db_handler.insert_block(
                    dict(
                        id=index,
                        address=index,
                        size=8,
                        requestedSize=8,
                        state="active_allocated",
                        allocEventId=index,
                        freeEventId=-1,
                    )
                )
                hook.pre_undo_event(TraceEntry(idx=index, action="alloc", _raw_frames=frames), state)
            with closing(sqlite3.connect(path)) as observer:
                self.assertEqual(observer.execute("SELECT count(*) FROM trace_entry_0").fetchone(), (50000,))
                self.assertEqual(observer.execute("SELECT count(*) FROM block_0").fetchone(), (50000,))
                self.assertEqual(observer.execute("SELECT count(*) FROM pt_snap_event_stack").fetchone(), (50000,))
                self.assertEqual(
                    observer.execute(
                        "SELECT count(*) FROM trace_entry_0 t LEFT JOIN callstack c ON c.id=t.callstackId "
                        "WHERE c.id IS NULL"
                    ).fetchone(),
                    (0,),
                )
            hook.pre_undo_event(
                TraceEntry(
                    idx=50000, action="alloc", _raw_frames=[{"filename": "rolled_back.py", "line": 2, "name": "g"}]
                ),
                state,
            )
            with patch.object(hook.db_handler, "_do_insert_events", side_effect=RuntimeError("next transaction")):
                with self.assertRaisesRegex(RuntimeError, "next transaction"):
                    hook.close()
            with closing(sqlite3.connect(path)) as observer:
                self.assertEqual(observer.execute("SELECT count(*) FROM trace_entry_0").fetchone(), (50000,))
                self.assertEqual(observer.execute("SELECT count(*) FROM pt_snap_event_stack").fetchone(), (50000,))
                self.assertEqual(observer.execute("SELECT count(*) FROM callstack").fetchone(), (1,))
                self.assertEqual(observer.execute("SELECT count(*) FROM pt_snap_frame_value").fetchone(), (1,))

    def test_deduplicates_shared_frames_and_preserves_formatted_text(self):
        with closing(sqlite3.connect(":memory:")) as conn:
            writer = CallstackWriter(conn)
            frames = [{"filename": "中文.py", "line": 2, "name": "f"}]
            first = TraceEntry(action="alloc", _raw_frames=frames)
            with patch.object(first, "get_callstack", wraps=first.get_callstack) as formatted:
                self.assertEqual(writer.intern(first), writer.intern(first))
                formatted.assert_called_once()
            duplicate = TraceEntry(action="alloc", _raw_frames=[dict(frames[0])])
            self.assertEqual(writer.intern(first), writer.intern(duplicate))
            self.assertEqual(conn.execute("SELECT callstack FROM callstack").fetchall(), [(first.get_callstack(),)])
            self.assertNotEqual(writer.intern(TraceEntry(action="alloc")), writer.intern(first))

    def test_new_slice_is_complete_and_text_is_recovered_by_join(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "slice.db"
            hook = DumpEventHooker(str(path), [0], TruncatedBlockRegistry())
            event = TraceEntry(
                idx=0, action="alloc", size=8, _raw_frames=[{"filename": "source.py", "line": 9, "name": "allocate"}]
            )
            hook.pre_undo_event(
                event, SimpleNamespace(device=0, total_allocated=8, total_activated=8, total_reserved=16)
            )
            # close 必须写出不足一个批次的尾部及其字典/有序帧，而不依赖调用方先 flush。
            hook.close()
            validate_member_structure(path, "0", 0, 0, schema_version=2)
            with closing(sqlite3.connect(path)) as conn:
                row = conn.execute(
                    "SELECT c.callstack FROM trace_entry_0 t JOIN callstack c ON c.id=t.callstackId"
                ).fetchone()
                self.assertEqual(row, (event.get_callstack(),))
                self.assertEqual(conn.execute("SELECT count(*) FROM pt_snap_event_stack").fetchone(), (1,))
            with self.assertRaisesRegex(ValueError, "layout disagree"):
                validate_member_structure(path, "0", 0, 0, schema_version=1)

    def test_failed_dump_does_not_commit_buffered_events(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "slice.db"
            hook = DumpEventHooker(str(path), [0], TruncatedBlockRegistry())
            hook.pre_undo_event(
                TraceEntry(idx=0, action="alloc"),
                SimpleNamespace(device=0, total_allocated=0, total_activated=0, total_reserved=0),
            )
            hook.close(commit=False)
            with closing(sqlite3.connect(path)) as conn:
                self.assertEqual(conn.execute("SELECT count(*) FROM trace_entry_0").fetchone(), (0,))

    def test_failed_tail_flush_rolls_back_and_closes_connection(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "slice.db"
            hook = DumpEventHooker(str(path), [0], TruncatedBlockRegistry())
            hook.pre_undo_event(
                TraceEntry(idx=0, action="alloc"),
                SimpleNamespace(device=0, total_allocated=0, total_activated=0, total_reserved=0),
            )
            with patch.object(hook.db_handler, "_do_insert_events", side_effect=RuntimeError("write failed")):
                with self.assertRaisesRegex(RuntimeError, "write failed"):
                    hook.close()
            hook.close(commit=False)
            with self.assertRaises(sqlite3.ProgrammingError):
                hook.db_handler.db.conn.execute("SELECT 1")
            with closing(sqlite3.connect(path)) as conn:
                self.assertEqual(conn.execute("SELECT count(*) FROM trace_entry_0").fetchone(), (0,))
