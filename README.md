# 钉钉定时发图（dsh-dingtalk-scheduler）

到点把你选定的图片准时发进钉钉会话（群聊或单聊）。

## 安装（其他用户）

方式一：命令行克隆后本地安装（推荐）：

```powershell
git clone https://github.com/wanhelei1/dsh-dingtalk-scheduler.git
```

然后在 DSH 里：**插件 → 添加插件 → 选择本地目录**，选中克隆得到的 `dsh-dingtalk-scheduler` 文件夹即可。安装完成后在插件列表找到「钉钉定时发图」，进入详情页使用。

方式二：下载 ZIP 解压后，同样通过 **添加插件 → 选择本地目录** 安装。

安装前置：本机需先装好 [dws](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli) 并执行一次 `dws auth login`，然后重启 DSH（详见下文「前置条件」）。

## 它解决什么问题

- **会话选择无错误**：面板和对话工具都从你钉钉账号的**真实会话列表**（`dws chat +conversation-list`）取目标，创建时校验、发送前再校验一次——不靠手填 ID，不猜名字。
- **准时发送**：任务持久化在本地，Host 内精确到点的定时器触发；DSH 重启错过的任务在宽限期内（默认 5 分钟）补发，更早的标记失败而不会迟到乱发。
- **图片保真**：本地原图经 dws 原生上传（init/upload/commit 流程）后以单条富文本消息发出，无压缩转链。

## 前置条件（一次性）

1. 安装 dws（钉钉官方开源 CLI）：
   - Windows PowerShell：`irm https://raw.githubusercontent.com/DingTalk-Real-AI/dingtalk-workspace-cli/main/scripts/install.ps1 | iex`
   - macOS / Linux：`curl -fsSL https://raw.githubusercontent.com/DingTalk-Real-AI/dingtalk-workspace-cli/main/scripts/install.sh | sh`
2. 在终端登录一次（浏览器授权，之后自动刷新令牌）：`dws auth login`
3. 重启 DSH（让 PATH 中的 dws 对插件进程可见）。

> 组织需要管理员在钉钉开放平台开启 CLI 访问（登录时会有引导卡片）。

## 两种用法

### 1. 网页面板

插件 → 已安装 → **钉钉定时发图** 详情页：

1. **拉取会话列表** → 搜索并点选目标（群聊/单聊都有标注）
2. 选择本地图片（PNG/JPG/GIF/WEBP/BMP，≤20MB）
3. 填发送时间（本地时区，`YYYY-MM-DD HH:mm:ss`）→ **创建定时任务**

任务列表实时倒计时，显示发送回执与失败原因；失败可一键重试，随时删除。

### 2. 对话创建

直接对 DSH 说，例如：

> 帮我明天早上 9 点把 C:\photos\banner.png 发到"市场部周报"群

助手会通过 `dingtalk_scheduler` 工具：列出会话 → 解析群名 → 唯一命中才创建；多候选或零命中会先问你。

## 发送机制

- 通道：`dws chat +messages-send --identity user --group <cid> --markdown "![...](./img.png)" --yes --wait-delivery`
- 身份：你登录 dws 的钉钉账号本人（不是机器人）
- 回执：`--wait-delivery` 返回钉钉投递结果，成功标准是 dws 退出码 0 且无 error 载荷

## 配置（可选）

插件行默认值开箱即用；如需覆盖，在 profile 的 `cordis.patch.yml` 中给 `dingtalk-scheduler` 行写 `config`：

```yaml
- id: dingtalk-scheduler
  name: dsh-dingtalk-scheduler
  config:
    dwsCommand: dws        # dws 可执行文件路径
    dataDir: ~/.dsh-dingtalk-scheduler  # 任务与图片数据目录
    leadMs: 3000           # 定时器提前就绪量（毫秒）
    graceMs: 300000        # 重启补发宽限期（毫秒）
```

改完重启 DSH 生效。

## 已知边界

- 图片单张 ≤20MB（钉钉媒体上传上限内）。
- 电脑需要保持开机且 DSH 运行——定时器在 DSH Host 进程里，不是云端服务。
- 组织未开通 CLI 访问时，`dws auth login` 会被管理员审批流程拦住（登录时有引导）。

## License

MIT
