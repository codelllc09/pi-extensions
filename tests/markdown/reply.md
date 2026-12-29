# Pi Agent 长对话导航侧边栏设计提案

## 1. 阅读场景

一次调试常常要读几十轮回复。读到末尾的一处错误时，我们想回到最初的假设，对照当时的输入和几次试验的结论。滚动查找会让眼前的段落离开屏幕，切换会话又会打断当前的思路。侧边栏可以利用宽屏上空出的区域，把每轮提问列成目录。浏览目录时，正文和输入框保持原位。选中一轮之后再定位到对应回复，并保留返回入口。遇到窄屏时先收起目录，让用户继续读完这一页。这样，提问、查找和返回可以在同一处完成。

> 我想看看最初的方案，同时保留眼前这段代码。

**阅读位置**优先。*查看目录*时保留草稿，~~自动跳转~~改为按 `Enter` 确认。参考 [Pi](https://pi.dev/)。

### 1.1 方案比较

| 方案 | 正文可见 | 操作 |
| --- | --- | --- |
| Sidebar | 是 | 在同一窗口选择 |
| Overlay | 部分 | 临时打开 |
| 独立窗口 | 是 | 切换焦点 |

---

## 2. 界面草图

```text
+------------------+--------------------------+
| History          | Current reply            |
|   01  Input      | Read without losing      |
| > 02  Layout     | the current position.    |
+------------------+--------------------------+
```

### 2.1 导航

#### 会话目录

##### 轮次条目

###### 焦点状态

- 当前轮次
  - 展开提问摘要
  - 保留原先行号
- [x] 默认折叠工具结果
- [ ] 允许按关键词过滤

## 3. 实现示例

1. 提取目录

   ```typescript
   // 每一条用户提问对应一个入口
   type Turn = { id: string; text: string };
   function label(turn: Turn) {
     return turn.text.split("\n")[0];
   }
   ```

2. 查找匹配项

```python
# 按关键词查找标题
def find(items, word):
    for item in items:
        if word in item:
            yield item
```

```bash
# 预览前几条记录
for item in "Input" "Layout" "Return"
do
  printf '%s\n' "$item"
done
```

```json
{
  "sidebar": { "position": "right", "preserveDraft": true, "restoreScrollPosition": true, "showToolResults": false, "collapseOnNarrowScreens": true }
}
```

---

### 4. 视觉参考

对照已有选择器的行距和焦点样式。

![现有卡片选择器界面参考](./packages/pi-artifact-cards/docs/images/picker.png)

### 5. 返回正文

按 `Esc` 回到原来的阅读位置，继续编辑草稿。
