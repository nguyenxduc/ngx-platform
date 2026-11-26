#!/usr/bin/env node
// Vòng 1 (bản mỏng): chặn lệnh ghi vào hệ thống thật trước khi Bash/PowerShell chạy.
// Exit 2 = chặn, stderr được trả về cho agent. Lớp bảo vệ thật sẽ là RBAC `agent-ro` trên cluster;
// hook này chỉ là lưới an toàn sớm, không phải ranh giới bảo mật.
import { pathToFileURL } from "node:url";

const RULES = [
  { re: /\bgit\s+push\b[^\n;&|]*\s(--force(?!-with-lease)\b|-f\b)/, why: "git push --force bị cấm. Mở PR thay vì ghi đè lịch sử." },
  { re: /\bgit\s+push\b[^\n;&|]*\s\+\S/, why: "git push với refspec '+' là force push." },
  { re: /\bkubectl\s+(?:\S+\s+)*?(apply|create|delete|edit|patch|replace|scale|drain|cordon|uncordon|taint|label|annotate|set|rollout\s+(restart|undo))\b/, why: "kubectl ghi trực tiếp bị cấm. Sửa manifest trong repo, mở PR để ArgoCD sync.", sandboxOk: true },
  { re: /\bhelm\s+(install|upgrade|uninstall|delete|rollback)\b/, why: "helm ghi trực tiếp bị cấm. Release do ArgoCD quản lý.", sandboxOk: true },
  { re: /\bterraform\s+(apply|destroy|import|state\s+(rm|mv|push))\b/, why: "terraform ghi trạng thái bị cấm. Chỉ được plan; người chạy apply." },
  { re: /\bargocd\s+app\s+(delete|sync|set|rollback|patch)\b/, why: "argocd thao tác ghi bị cấm. Đổi qua Git, không qua CLI." },
];

// shortcut: chỉ nhận cờ namespace dạng chữ, không xét context/kubeconfig; nâng cấp khi có RBAC agent-ro.
const SANDBOX = /(?:-n|--namespace)[=\s]+sandbox\b/;

export function check(command) {
  for (const rule of RULES) {
    if (!rule.re.test(command)) continue;
    if (rule.sandboxOk && SANDBOX.test(command)) continue;
    return rule.why;
  }
  return null;
}

async function main() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  let command = "";
  try {
    command = JSON.parse(raw)?.tool_input?.command ?? "";
  } catch {
    return; // input lạ: không chặn nhầm, để lớp khác xử lý
  }
  const why = check(command);
  if (why) {
    process.stderr.write(`[apply-gate] ${why}\nLệnh bị từ chối là quyết định cuối: không viết lại, không tách lệnh, không đổi tool. Báo cho người dùng.\n`);
    process.exit(2);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();
