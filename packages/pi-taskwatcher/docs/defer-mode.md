# 讓位模式設計：`PI_AUTOBG_BASH=off`

bash 接管的可讓位開關。沙箱類擴展（gondolin 等）同樣以同名注冊接管
bash 時，本插件整體退出 §1、把看護能力（§2/§3）留在場。

## 背景與平臺結論

- pi 對「同名工具被兩個擴展注冊」是致命衝突：交互模式直接 exit 1，
  與加載方式（目錄自動發現 / `-e` 顯式 / packages）無關。
- gondolin（micro-VM 沙箱）接管 read/write/edit/bash/grep/find/ls 七件套，
  與 autobg 的 §1 搶同一個 `bash`。二者無法同會話共存。
- **平臺能力邊界**：demote 的本質是控制工具調用的返回時機，實施點
  必須在 execute/ops 層；事件層只有觀察（`tool_execution_start/update/
  end`）與 abort 整個 run（`uiCtx.abort()`）。因此「不接管仍 demote」
  在當前 pi 上不可能——讓位是能力邊界內的最大子集，不是實現妥協。

## 開關

| env / flag | 行爲 |
|---|---|
| 未設（默認） | 完全不變：§1 接管 bash（demote）+ §2 + §3 |
| `PI_AUTOBG_BASH=off` | §1 整體跳過；§2 收編 bash；§3 不變 |
| `pi --gondolin`（gondolin-launcher 擴展的 flag） | 同 `off`（argv 信號隱含讓位，公告記爲 `--gondolin`；垃圾 env 值同時被報告爲 ignored） |
| 其他任意值 | 視爲無效 → 回退默認（接管），值進 `envIssues` 報告 |

消毒哲學與 `envNum()` 一致：垃圾值不生效但必須出聲（不變量 §4）。

## 讓位語義

1. **§1 整體跳過**：不 `createBashTool`、不注冊同名 `bash`。此進程內
   bash 歸屬其他擴展（沙箱）或內建。
2. **§2 收編 bash**：讓位時從 `SKIP_WATCH` 動態移除 `"bash"`。bash
   進入 stall watch 全流程：stall 告警（notify + steer）→ 進度刷新
   （`onData` → `tool_execution_update` → `lastActivityAt`）→ ABORT_S
   靜默 auto-abort。powershell 不動：Windows 路徑，非本開關範疇。
3. **§3 不變**：MCP 看護照常。

### 收編後的行爲鏈（與 demote 的本質差異）

- stall：bash 無輸出 `STALL_S` → 告警 + steer，模型在下個決策點收到
  「換小步調用」建議。與現有 §2 對任意工具的行爲一致。
- auto-abort：靜默 `ABORT_S` → `uiCtx.abort()` → **殺整個 run** →
  沙箱擴展 ops 的 abort 信號鏈終止 VM 內進程。進程不存活、無日志
  轉移、無 bg 任務文件——demote 的「不殺進程、優雅轉後臺」在讓位
  模式下不存在，結局是「提醒 → 仍無進展 → 中止並換路線」。
- 若沙箱不在場（設了 env 但沒加載 gondolin）：內建 bash 裸跑，行爲
  同上——收編對內建 bash 一樣生效。開關語義與沙箱存在與否解耦。

### 公告

讓位生效時，`session_start` 與 `envIssues` 公告同點發一條 info：

```
[autobg] PI_AUTOBG_BASH=off — bash takeover skipped (owner: sandbox or
builtin); stall watch + MCP guard active
```

恰好一次；不重複刷屏。

## 非目標

- **不做 argv / `-e` 探測**：通用插件不特判 gondolin；`-e` 存在性判斷
  誤傷面大。啓動組合由外層 wrapper（`PI_AUTOBG_BASH=off pi -e …`）承擔。
- **不做 bash 專屬 STALL/ABORT 閾值**：複用全局值；有真實需求再加。
- **不做「殺後後臺重跑」僞 demote**：非冪等命令副作用不可接受。
- **不改 §2/§3 核心邏輯**：只動 SKIP_WATCH 與注冊分支。

## 測試計劃（不變量 §4：新行爲必須證明它會響）

復用 `tests/test-extension.mjs` 的 mock-harness 模式，新增
`tests/test-defer.mjs`：

1. `PI_AUTOBG_BASH=off`：`registerTool` 未收到 `bash`；
   `tool_execution_start` handler 在場。
2. 收編生效：讓位加載後派發 bash 的 start 事件 → watched 集含 bash。
3. 默認/垃圾值：bash 注冊照常；垃圾值 → `envIssues` 報告出現。
4. 讓位公告恰好出現一次（session_start 後 notes 含且僅含一條）。
5. 僵屍防護：讓位分支不引入未清理的定時器（收編 bash 的 watch tick 爲 unref + tick 自清）；現有退出用例保持通過。

## 文檔更新

- README 配置表加 `PI_AUTOBG_BASH`；頭注釋 §1 加讓位說明一段。

## 未來

pi 若提供 BashOperations 鏈（ops 組裝）機制：讓位分支升級爲「向組裝
者提供 demote wrapper」，開關語義不變——`off` 從「退出接管」變爲
「只出 wrapper、不注冊工具」。
