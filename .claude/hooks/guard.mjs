#!/usr/bin/env node
// Vòng 1 (bản mỏng): chặn lệnh ghi vào hệ thống thật trước khi Bash/PowerShell chạy.
// Exit 2 = chặn, stderr được trả về cho agent. Lớp bảo vệ thật là RBAC `agent-ro` trên cluster,
// và chỉ có hiệu lực khi kubectl dùng token agent-ro (kubeconfig của agent không chứa admin).
// Hook này chỉ là lưới an toàn sớm, không phải ranh giới bảo mật.
import { pathToFileURL } from "node:url";

// Động từ có thể đứng sau cờ toàn cục (vd `helm -n shop upgrade`, `git -C x push`), nên không neo vào vị trí.
const RULES = [
  { re: /\bgit\b[^\n]*\bpush\b[^\n]*(\s--force(?!-with-lease)\b|\s-f\b|\s\+\S)/, why: "git push ép (force) bị cấm. Mở PR thay vì ghi đè lịch sử." },
  { re: /\bgit\b[^\n]*\bpush\b[^\n]*\s(HEAD:)?(refs\/heads\/)?main\b/, why: "push trực tiếp main bị cấm (CLAUDE.md: đi qua PR). Push nhánh rồi mở PR." },
  { re: /\bkubectl\b(?:\s+\S+)*?\s(apply|create|delete|edit|patch|replace|scale|drain|cordon|uncordon|taint|label|annotate|set|run|debug|cp|attach|expose|port-forward|rollout\s+(restart|undo))\b/, why: "kubectl ghi trực tiếp bị cấm. Sửa manifest trong repo, mở PR để ArgoCD sync.", sandboxOk: /\b(apply|create)\b/ },
  { re: /\bhelm\b[^\n]*\s(install|upgrade|uninstall|delete|rollback)\b/, why: "helm ghi trực tiếp bị cấm. Release do ArgoCD quản lý." },
  { re: /\bterraform\b[^\n]*\s(apply|destroy|import|state\s+(rm|mv|push))\b/, why: "terraform ghi trạng thái bị cấm. Chỉ được plan; người chạy apply." },
  { re: /\bargocd\b[^\n]*\sapp\s+(delete|sync|set|rollback|patch)\b/, why: "argocd thao tác ghi bị cấm. Đổi qua Git, không qua CLI." },
  { re: /\b(bootstrap|agent-kubeconfig)\.sh\b/, why: "Script này dùng kubeconfig admin; người chạy, không phải agent." },
];

// Mọi kubectl của agent phải đi qua context agent-ro (RBAC read-only). Cấm exec, đọc secret, đổi kubeconfig.
const AGENT_CTX = /--context(?:=|\s+)agent-ro\b/;
const KUBECTL_EXEC = /\bkubectl\b(?:\s+\S+)*?\s(exec|cp)\b/;
const SECRET = /\bsecrets?\b/i;
const KUBECONFIG_OVERRIDE = /\bKUBECONFIG=|--kubeconfig\b/;

// shortcut: chỉ nhận cờ namespace dạng chữ; tách lệnh theo ; && || | và xuống dòng, không phân tích shell đầy đủ.
const SANDBOX = /(?:-n|--namespace)[=\s]+sandbox\b/;
const SUBSHELL = /\$\(|`/;
const KUBE_TOOL = /\b(kubectl|helm|argocd|terraform)\b/;

function segmentReason(seg) {
  if (/\bkubectl\b/.test(seg)) {
    if (!AGENT_CTX.test(seg)) return "kubectl phải có --context agent-ro. Agent không dùng kube context khác.";
    if (KUBECTL_EXEC.test(seg)) return "kubectl exec/cp bị cấm: agent không chạy lệnh trong pod.";
    if (SECRET.test(seg)) return "Không đọc secret: agent-ro không có quyền và đây là lưới sớm.";
  }
  if (KUBE_TOOL.test(seg) && KUBECONFIG_OVERRIDE.test(seg)) return "Không đổi kubeconfig trong lệnh: agent dùng kubeconfig đã cấu hình sẵn.";
  for (const rule of RULES) {
    if (!rule.re.test(seg)) continue;
    if (rule.sandboxOk && SANDBOX.test(seg) && rule.sandboxOk.test(seg)) continue;
    return rule.why;
  }
  return null;
}

export function check(command) {
  // Thay thế cấu trúc shell không phân tích được bằng chặn thẳng: $(...) và backtick có thể tự tạo lệnh kube.
  if (SUBSHELL.test(command) && KUBE_TOOL.test(command)) return "Không dùng $(...) hay backtick quanh lệnh kube: không phân tích được.";
  for (const seg of command.split(/;|&&|\|\||\||\n/)) {
    const why = segmentReason(seg);
    if (why) return why;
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
