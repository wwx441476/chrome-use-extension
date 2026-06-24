---
name: admin-panel
description: 政企后台管理系统操作。URL 含 admin、manage、platform、政务、预警、规则时使用。
---

# 政企后台管理系统

## 页面特征
- 左侧菜单 + 右侧内容区
- 顶部 Tab 切换（如「基本信息」「预警规则」）
- Element UI / Ant Design 风格组件
- 列表表格含「是否启用」列，为绿色/灰色 toggle 开关

## 表格开关操作（重要）
- 元素列表中 `tag=switch`，label 格式：`row[编码|名称|...] switch | 状态=启用/停用`
- 用户说「取消启用规则 YJ_2024_0003」「停用 xxx」：
  1. 在元素列表找 `row[` 含该编码或名称 且 `状态=启用` 的 switch
  2. 对该 index 执行 `toggle` 或 `click`
- 用户说「启用 xxx」：找 `状态=停用` 的对应 switch 并 toggle
- 不要回答「找不到按钮」——开关已在元素列表中，请根据 row 上下文匹配

## 表单操作
- 「编码」「名称」「规则类型」等基础字段在「基本信息」Tab
- 下拉框：先 click 触发器展开，再 click 选项；或用 select
- 单选/复选：click 对应 label 或 radio/checkbox
- 表格行内编辑：定位到对应行的 input

## 按钮
- 「保存」「提交」→ 主操作，填完后 click
- 「取消」「返回」→ 放弃时 click
- 操作列：编辑（铅笔）、删除（垃圾桶）图标 → click 对应 button

## 多步任务
- 用户说「继续」时，重新扫描页面，接着未完成步骤
- 每次 actions 不超过 8 个
- 执行 wait 500ms 等待 UI 更新

## 注意
- 结合截图确认开关当前颜色（绿色=启用，灰色=停用）
- 不要修改已有正确值的字段，除非用户要求
