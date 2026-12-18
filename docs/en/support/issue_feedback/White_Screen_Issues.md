# White Screen Issues

## White Screen on MindStudio Startup

### Problem Description

Version: MindStudio 8.2.RC1.B120

OS: win11

![image](figures/White_Screen_Issues/mindstudio-white-screen.png)

### Solution

This can be temporarily resolved by using the frontend-backend separated startup method.

---

## White Screen When Loading Memory

### Problem Description

![image](figures/White_Screen_Issues/memory-loading-white-screen.png)

### Solution

[Cause]

The line chart data source `memory_record.csv` is too large, reaching 1.3 GB, causing the page to run out of memory (OOM).

![image](figures/White_Screen_Issues/memory-record-csv-large.png)

[Resolution]

MindStudio Insight 8.3 optimizes the memory page.
