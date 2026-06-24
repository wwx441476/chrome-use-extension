---
name: web-login
description: 网页登录表单自动填写。用户提到登录、用户名、密码、账号时使用。
---

# 网页登录

## 识别登录表单
- 优先找 `type=password` 的 input，其前面的 input 通常是用户名
- placeholder/label 含「用户名」「账号」「手机」「邮箱」→ 用户名框
- placeholder/label 含「密码」「password」→ 密码框
- 按钮文字含「登录」「登 录」「Sign in」「Login」→ 提交按钮

## 操作流程
1. fill 用户名 → fill 密码 → click 登录按钮
2. 若有「记住账号」且用户未要求，可跳过
3. 若有验证码，message 中提示用户手动输入

## 注意
- 用户信息直接从用户消息提取，不要编造
- index 必须来自元素列表
