# npm 发布令牌（NPM_TOKEN）更新手册

本仓发布由 `.github/workflows/release.yml` 在推送 `v*` tag 时执行，`npm publish` 使用仓库 secret `NPM_TOKEN`（注入为 `NODE_AUTH_TOKEN`）。`drscrewdriver` 是用户账号，没有 org secret，因此每个仓各存一份同名 secret。npm 的 granular token 有效期有限（当前为 90 天）；过期或权限不足时，CI 的 `npm publish` 会返回 401/404。

## 安全红线

- **不读明文**：不要 `cat ~/.npmrc`、`echo $TOKEN`、`printenv`，也不要把 token 贴进对话、issue、PR、日志或提交。
- **不落临时文件**：除本机 `~/.npmrc` 与 GitHub secret 外，不写任何含 token 的临时文件。
- **不走参数**：不要把 token 作为命令行参数（进程列表和 shell 历史可见）；只用 stdin/管道传递。
- **只验证元数据**：用 `npm whoami`、`gh secret list`（只显示名称与更新时间，不显示值）确认状态。

## 轮换步骤

### 1. 生成新 token（npmjs.com）

1. 登录 https://www.npmjs.com → Access Tokens → Generate New Token。
2. 选择 **Granular Access Token**（推荐）：有效期 90 天；Packages and scopes 只勾 `dsh-manage-session`；权限 **Read and write**。
3. 复制新 token（只显示一次）。

### 2. 更新本机 `~/.npmrc`（不回显）

推荐用交互式登录，token 不经过 shell 历史：

```bash
npm login --registry=https://registry.npmjs.org
npm whoami --registry=https://registry.npmjs.org   # 只应输出 drscrewdriver
```

如果必须写入页面生成的 token，用不回显的 `read` 加 Node 写文件（token 只经环境变量传给子进程，不出现在命令行）：

```bash
read -rsp "npm token: " NPM_TOKEN; echo
node -e "const fs=require('fs'),os=require('os'),p=require('path');const f=p.join(os.homedir(),'.npmrc');let t=fs.existsSync(f)?fs.readFileSync(f,'utf8'):'';t=t.replace(/^\s*\/\/registry\.npmjs\.org\/:_authToken=.*$/m,'');if(t&&!t.endsWith('\n'))t+='\n';fs.writeFileSync(f,t+'//registry.npmjs.org/:_authToken='+process.env.NPM_TOKEN+'\n',{mode:0o600});"
unset NPM_TOKEN
```

PowerShell 可用 `Read-Host -AsSecureString` 读取后仅在写入文件时转换，过程中不要打印；或直接使用 `npm login`。

### 3. 同步到 GitHub secret（token 不进终端）

```bash
node -e "const fs=require('fs'),os=require('os'),p=require('path');const t=fs.readFileSync(p.join(os.homedir(),'.npmrc'),'utf8');const m=t.match(/^\s*\/\/registry\.npmjs\.org\/:_authToken\s*=\s*(\S+)/m);if(!m)process.exit(2);process.stdout.write(m[1])" | gh secret set NPM_TOKEN --repo drscrewdriver/dsh-manage-session
```

- 左侧 Node 只把 token 写到 stdout，由 `gh secret set` 从 stdin 读取；终端不显示 token。
- 若命令失败，不要加 `set -x` 或打印中间值；只检查 `~/.npmrc` 是否存在该键。
- 验证（看不到值）：

```bash
gh secret list --repo drscrewdriver/dsh-manage-session
```

应看到 `NPM_TOKEN` 且 Updated 时间更新。

### 4. 验证发布通道并吊销旧 token

1. 推送下一个 tag（`vX.Y.Z` 或 `vX.Y.Z-rc.N`），或在 Actions 里手动 `workflow_dispatch` 运行 `release.yml`（`dry_run=true` 只打包不发布）。
2. 确认 `npm publish` 步骤成功；用 `npm view dsh-manage-session@<version> version --registry=https://registry.npmjs.org` 核对。
3. 成功后到 npmjs.com 吊销旧 token（Access Tokens → 旧 token → Delete）。

## 排查

- **`npm publish` 401/404**：先 `gh secret list` 看 `NPM_TOKEN` 是否存在且时间已更新；常见原因是 token 过期或没有该包写权限。按上面轮换后重新运行 release run，不要用旧 secret 重试。
- **403 / OTP 错误**：token 类型或权限不对；重新生成 granular token（Read and write）。
- **不要在排查时读取 secret 明文**：GitHub 不回显 secret 值；本地 `~/.npmrc` 也不要打印。

## 相关文件

- `.github/workflows/release.yml`
- 伞仓 `../README.md` §13「CI 发版通道」
