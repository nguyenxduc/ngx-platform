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
  { re: /\b(bootstrap|agent-kubeconfig|pg-restore|pg-backup-pull|alert-email)\.sh\b/i, why: "Script này dùng kubeconfig admin; người chạy, không phải agent." },
  // shortcut: xet tung doan lenh, nen `cd ~/.ngx-platform && cat x.env` lot; chan chinh la deny
  // Read(~/.ngx-platform/**) trong settings.json va RBAC agent-ro (khong doc Secret).
  { re: /\.ngx-platform\b[\s\S]*\.env\b|\.env\b[\s\S]*\.ngx-platform\b/i, why: "File .env trong ~/.ngx-platform chứa mật khẩu (DB, SMTP, Grafana): agent không đọc." },
  { re: /\bgh\b[^\n]*\bpr\s+merge\b[^\n]*\s--admin\b/, why: "gh pr merge --admin bỏ qua branch protection (Apply Gate). Chờ CI xanh rồi merge thường." },
  { re: /\bgh\b[^\n]*\brepo\s+edit\b[^\n]*\s--(visibility|default-branch)\b/, why: "Không đổi visibility/default branch: repo private trên gói Free không còn branch protection." },
  { re: /\bgh\b[^\n]*\bauth\s+token\b|\bgh\b[^\n]*\bauth\s+status\b[^\n]*\s(-t|--show-token)\b|\bgit\b[^\n]*\bcredential\s+fill\b/, why: "Không lấy token gh ra dùng ở tool khác: gọi gh trực tiếp để hook còn xét được lệnh." },
  { re: /\bgh\b[^\n]*\brepo\s+rename\b/, why: "Không đổi tên repo: ArgoCD và Apply Gate trỏ theo tên, chỉ người đổi." },
  // shortcut: chỉ chống lộ vô tình; `env`, `gci env:` và mọi tiến trình con vẫn thấy GH_TOKEN
  // (token chỉ mang quyền của agent). Deny Read settings.local.json cũng chỉ áp cho tool Read.
  { re: /\bGH_TOKEN\b|settings\.local\.json/i, why: "GH_TOKEN (trong .claude/settings.local.json) là token gh của agent: không đọc, không in, không đưa sang tool khác. Gọi gh trực tiếp." },
  // Token owner (admin) vẫn nằm trong keyring gh và Git Credential Manager của cùng user OS.
  { re: /\benv\s+(-[A-Za-z0-9]*[iu]|-(?=\s)|--ignore-environment|--unset)|\bcredential-manager\b|\bgh\b[^\n]*\bauth\s+(switch|login|logout|setup-git)\b/i, why: "Không bỏ GH_TOKEN để quay về token owner trong keyring/Credential Manager: agent chỉ dùng PAT của nó." },
];

// Apply Gate nằm ở branch protection của GitHub: agent không tự sửa nó (REST, GraphQL, visibility,
// đổi tên nhánh). Đọc thì được. GitHub cũng từ chối vì PAT của agent không có quyền ghi Administration;
// nhưng token owner vẫn nằm trên máy (keyring) nên đây vẫn là lưới, không phải ranh giới cứng.
// shortcut: khớp cả chuỗi nằm trong commit message (chặn nhầm, viết lại câu); ưu tiên không lọt.
const GH_API = /\bgh(?:\.exe)?\s+api\b/i;
const GATE_REST = /\/(protection|rulesets|rename)\b/;
const REPO_SETTING = /\s(?:-[fF]|--field|--raw-field)[=\s]*["']?(visibility|private|default_branch)=/i;
const METHOD_WRITE = /\s(?:-X|--method)[=\s]*(PUT|POST|PATCH|DELETE)\b/i;
const FIELDS = /\s(?:-[fF]|--field|--raw-field|--input)/;
const METHOD_GET = /\s(?:-X|--method)[=\s]*GET\b/i;
const GATE_MUTATION = /\bmutation\b[\s\S]*(BranchProtectionRule|Ruleset)/i;
const GQL_FROM_FILE = /\bgraphql\b[\s\S]*(\s(?:-F|--field)[=\s]*["']?query=@|\s--input\b)/i;
// Ghi vào chính repo (repos/<o>/<r>): đổi được visibility, tên, default branch (kể cả qua --input).
const REPO_ROOT = /\brepos\/[^\s/]+\/[^\s/?"']+(?=$|[\s?"'])/;
const GATE_WHY = "Không sửa branch protection/ruleset/visibility: đó là Apply Gate, chỉ người đổi.";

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
  if (GH_API.test(seg)) {
    // gh api có field mà không ghi -X thì mặc định POST; nhiều -X thì cái ghi được tính.
    const write = METHOD_WRITE.test(seg) || (FIELDS.test(seg) && !METHOD_GET.test(seg));
    if (write && (GATE_REST.test(seg) || REPO_SETTING.test(seg) || REPO_ROOT.test(seg))) return GATE_WHY;
  }
  for (const rule of RULES) {
    if (!rule.re.test(seg)) continue;
    if (rule.sandboxOk && SANDBOX.test(seg) && rule.sandboxOk.test(seg)) continue;
    return rule.why;
  }
  return null;
}

export function check(command) {
  // Nối dòng tiếp (bash `\`, PowerShell backtick) trước khi tách: không thì cờ ở dòng sau lọt.
  const flat = command.replace(/[\\`]\r?\n/g, " ");
  // Thay thế cấu trúc shell không phân tích được bằng chặn thẳng: $(...) và backtick có thể tự tạo lệnh kube.
  if (SUBSHELL.test(flat) && KUBE_TOOL.test(flat)) return "Không dùng $(...) hay backtick quanh lệnh kube: không phân tích được.";
  // Query GraphQL có thể trải nhiều dòng trong chuỗi: xét cả lệnh, không xét từng dòng.
  if (GH_API.test(flat) && GATE_MUTATION.test(flat)) return GATE_WHY;
  if (GH_API.test(flat) && (GQL_FROM_FILE.test(flat) || (/\bgraphql\b/i.test(flat) && SUBSHELL.test(flat))))
    return "GraphQL lấy query từ file hoặc $(...): hook không kiểm được nội dung. Viết query ngay trong lệnh.";
  for (const seg of flat.split(/;|&&|\|\||\||\n/)) {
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
