---
name: form-fill
description: 填写网页表单必填项。用户说填表、必填项、帮我填写、补全表单时使用。
---

# 表单填写

## 识别必填项
- label 或字段旁有红色 `*`、`required` 属性
- placeholder 含「请输入」「请选择」且当前为空
- 截图中标注为必填的字段

## 填写策略
1. 先扫描所有空白的 input、textarea、select
2. 按从上到下、从左到右顺序填写
3. 下拉框用 select 操作；无法 select 时用 click 打开后 click 选项
4. 日期字段填合理默认值（如今日）除非用户指定
5. 数字/金额字段填合理占位值（如 10000）除非用户指定

## 复杂表单
- 分步表单：先填当前可见区域，done=false，message 提示继续
- 表格内嵌字段：注意 `[iframe-xxx]` 前缀的元素
- 填写后若需保存，click「保存」「提交」「确定」按钮

## 输出
- message 说明填了哪些字段
- 无法确定的字段在 message 中列出并询问用户
