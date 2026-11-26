---
name: contract
description: Biến một yêu cầu ngắn thành task rõ ràng (goal, input, output, scope, done, non-goals) và kiểm tra các fact trong yêu cầu với trạng thái thật trước khi làm. Dùng ở đầu mọi task trong ngx-platform đụng tới cluster, chart, pipeline, policy, hoặc khi user gõ /contract.
---

# Prompt contract

Trước khi lập kế hoạch hay sửa gì, viết contract này ra chat (ngắn, mỗi mục 1–2 dòng):

```
GOAL:      kết quả user muốn, một câu
INPUT:     thứ đã có (file, app, namespace, run id…)
OUTPUT:    thứ sẽ tạo ra (file đổi, PR, báo cáo)
SCOPE:     được đụng vào đâu
DONE:      điều kiện kiểm chứng được, kèm lệnh kiểm (vd: `argocd app get shop` = Synced/Healthy)
NON-GOALS: những gì cố ý không làm lần này
```

## Kiểm fact trước khi dựa vào

Mỗi tên riêng trong yêu cầu (app, namespace, deployment, nhánh, run id, file) phải được tra lại bằng lệnh đọc, ví dụ `kubectl get deploy -n <ns>`, `argocd app list`, `git ls-files`, `gh run view <id>`. Ghi kết quả dưới contract:

```
FACTS: ns shop ✓ | deploy api ✓ | app "shop-staging" ✗ không tồn tại (có: shop)
```

Fact sai thì dừng và hỏi user, không tự đoán thay thế.

## Đọc memory

Đọc `memory/INDEX.md`: mục "Security pins" trước, rồi mục trùng scope của task. Pin nào áp dụng thì nhắc tên nó trong SCOPE hoặc NON-GOALS.

## Đường ghi

Mọi thay đổi lên hệ thống thật đi qua Git: sửa file → security-auditor → commit → PR. Không `kubectl apply`, `helm upgrade`, `terraform apply` trực tiếp (hook sẽ chặn). Ngoại lệ duy nhất: namespace `sandbox`.

## Kết thúc task

Chạy lệnh trong DONE và dán kết quả. Có bài học đáng nhớ (thứ sẽ làm lần sau đỡ mất thời gian) thì ghi:

```
node scripts/memory.mjs add <security|gotcha|note> <scope> "<một dòng, ≤300 ký tự, không secret>"
```
