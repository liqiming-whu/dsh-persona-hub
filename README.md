<div align="center">

# ✨ Persona Hub · 人设控制台

**DeepSeek Harness 原生人设中控台：内置三人设、双形象切换、实时会话遥测，以及可对话的人设管理 Skill**

[![Platform](https://img.shields.io/badge/Platform-DeepSeek%20Harness-6366F1?style=flat-square)](#)
[![Personas](https://img.shields.io/badge/Personas-Hajimi%20%7C%20XiaoKe%20%7C%20Jingyu-EC4899?style=flat-square)](#)
[![Skill](https://img.shields.io/badge/Bundled%20Skill-persona--assistant-10B981?style=flat-square)](#-人设管理-skill)

</div>

---

## 📦 插件一览

| 组成 | 名称 | 类型 | 说明 |
| :--- | :--- | :---: | :--- |
| [`dsh-persona-hub`](./package.json) | **人设控制台** (`persona-hub`) | DSH 插件（Host + Client） | 左侧栏快捷角色卡 + 原生右侧栏面板 + 设置页管理视图；一键切换人设、预览双形象、显示会话与上下文负载 |
| [`assets/hajimi-persona`](./assets/hajimi-persona) | **哈基米 · 猫娘拍档** (`hajimi-persona`) | 内置人设 | 星空银发猫耳工作拍档，内置写实观星台形象与 `ai-girls` 二次元成年版双参考图 |
| [`assets/xiaoke-persona`](./assets/xiaoke-persona) | **小克 · 大小姐拍档** (`xiaoke-persona`) | 内置人设 | 端庄优雅、有代码审美洁癖的名门大小姐拍档，内置午后书房写实形象与二次元双参考图 |
| [`assets/xiaojingyu-persona`](./assets/xiaojingyu-persona) | **小鲸鱼 · 深海鲸鱼娘** (`xiaojingyu-persona`) | 内置人设 | 自称“本鱼”的 DeepSeek 深海鲸鱼娘拍档，内置写实深海研究室形象与二次元女仆立绘 |
| [`SKILL.md`](./SKILL.md) | **人设管理助手** (`persona-assistant`) | 内置 Skill | 指导并执行人设的创建、导入（本地 / GitHub）、移植适配、验证与删除 |

---

## 裸模工具预设

在**新会话发送第一条消息前**选择预设。两个预设分别沿用 DSH 0.4.0-rc.2 内置的创造模式和 PTC 模式，去掉默认编码助手身份和常规工具指导词。两者共用人设控制台的裸模提示词（支持会话覆盖），不改动官方预设，也不会复制用户对官方预设的私有修改。

| 预设 | 模型看到的工具 | 适用场景 |
| --- | --- | --- |
| 裸模 · 工具模式 (`bare-tools`) | 从创造模式与本预设共同提供的候选中勾选，直接显示为原生工具，最多 128 项 | 模型直接按名称调用工具，或需要精简工具列表 |
| 裸模 · PTC 模式 (`bare-ptc`) | 只有 `run_code` 一个入口，保留官方调用协议和按当前会话生成的 SDK | 网关限制顶层工具数量，或希望用程序组合调用 |

**工具清单。** 在「设置 → 人设控制台 → 裸模 · 工具模式」查看或修改。DSH 0.4 已移除 `workflow`，Windows 推荐清单最多 84 项，涵盖文件与终端、浏览器、图像与音视频、子智能体、定时任务、任务看板和上下文管理等工具。推荐项按可用插件筛选，Windows 用 `pwsh` 和 `win_bash`（后者需要对应插件），macOS 和 Linux 用 `bash`，不拿无关工具补位。`working_directory`、`render_ui`、`validate_dsh_ui` 不再默认勾选，仍可手选。手选清单优先；清空表示不提供常规工具，不等于恢复推荐。联网工具仅在宿主为当前会话开放后可用。宿主提供计划退出操作时，它占用 128 项中的一个位置。PTC 模式不走这份清单。

**宿主上下文与可选提示分开。** 两种预设均保留工作区指令、时间、当前工作目录、权限策略和计划模式的必要状态提示。「设置 → 人设控制台 → 裸模提示词注入」只控制额外的人设和插件提示，默认不勾选，不影响普通会话。

- 勾选「注入当前会话人设」后直接复用有效人设；未绑定的会话跟随默认，明确选择「不用人设」则不注入。自定义提示词用于额外要求，仍支持会话覆盖，无需复制人设。
- 插件只可贡献**该会话中本已存在、已适配的命名提示段**。目前适配状态卡和 GenUI；勾选不会加载插件、调用它的工具或开启它已关闭的功能。这个选择器不会把未适配插件的系统提示或匿名提示钩子作为可选段注入。
- 保存后的选择在下一次组装请求时读取，不会改写历史消息。即使都不选，PTC 模式仍保留调用必需的技术说明和 SDK。

**从旧版升级。** 不再依赖 `dsh-ops`，不再注册 `bare-ops-ptc`。旧会话如绑定了已移除的预设，请新建会话选择上述任一模式。旧工具清单里的 `ops_` 项在读取时忽略，不会自动改写配置或切回推荐清单。

## 🖼️ 面板效果预览

`persona-hub` 注册在 DSH 原生右侧边栏中，与对话区共享同一列布局（可拖动调宽、可全屏），不遮挡会话：

<div align="center">

<table align="center">
  <tr>
    <th align="center" width="33%">🐋 小鲸鱼（当前激活）</th>
    <th align="center" width="33%">🐱 哈基米（图鉴预览）</th>
    <th align="center" width="33%">☕ 小克（图鉴预览）</th>
  </tr>
  <tr>
    <td align="center">
      <img src="./docs/images/panel-xiaojingyu.jpg" alt="小鲸鱼面板：激活态 + 人设图鉴 + 会话统计" width="220" />
    </td>
    <td align="center">
      <img src="./docs/images/panel-hajimi.jpg" alt="哈基米面板：预览态 + 人设图鉴 + 会话统计" width="220" />
    </td>
    <td align="center">
      <img src="./docs/images/panel-xiaoke.jpg" alt="小克面板：预览态 + 人设图鉴 + 会话统计" width="220" />
    </td>
  </tr>
</table>

</div>

> 以上为右栏面板的真实截图（浅色主题），三张都包含「已安装人设图鉴」与「会话模型与调用统计」；小鲸鱼为完整激活态，哈基米与小克为点击卡片后的「预览中（未启用）」态。内置三人设不含其他角色。

面板自上而下包含：

1. **当前激活人设**：头像、名称、运行状态徽标、一句话性格摘要，以及一键「停用人设／启用此人设」。
2. **双形象切换**：写实形象（默认）与第二参考图之间即时切换，用于确认生图时的面部一致性基准。
3. **形象预览**：真实读取本地参考图，与生图实际使用的图片同源。
4. **建议提问**：点击即填入聊天输入框并复制，便于快速进入角色语境。
5. **已安装人设图鉴**：每行最多 5 张角色卡（内置 3 张 + 外部人设），显示激活状态并可一键切换。
6. **会话与上下文负载**：当前模型、提问轮数、生图调用次数、上下文占用进度条。
7. **时间来源徽标**：显示当前时间由「环境上下文」还是「内置兜底」提供（见下）。

**人设状态徽标（1.11.2）**：可在 `plugin.json` 的 `statusBadge.schedules` 声明日期范围；`startDay > endDay` 表示跨到下个月，`month` 指起始月。起始日不存在时跳过本次排期；结束日超出月末则截到实际末日。比如二月 27–31 日，平年 28 日显示 `{day}/{totalDays}` 为 `2/2`，`{endDay}` 为 `28`。仅当选择第二参考图且该人设确有第二张图时使用 `secondaryText`，否则使用 `text`。

---

## 🎭 内置角色双形象

每套人设均内置 **写实主参考图（默认）** 与 **`ai-girls` 二次元成年版立绘**，可在面板中一键切换查看，或在生图时自动引用：

<table align="center">
  <tr>
    <th align="center" width="25%">哈基米 · 写实形象 (默认)</th>
    <th align="center" width="25%">哈基米 · 二次元成年版</th>
    <th align="center" width="25%">小克 · 写实形象 (默认)</th>
    <th align="center" width="25%">小克 · 二次元成年版</th>
  </tr>
  <tr>
    <td align="center">
      <img src="./assets/hajimi-persona/realistic.jpg" alt="哈基米写实形象" width="200" />
    </td>
    <td align="center">
      <img src="./assets/hajimi-persona/anime.jpg" alt="哈基米二次元形象" width="200" />
    </td>
    <td align="center">
      <img src="./assets/xiaoke-persona/realistic.jpg" alt="小克写实形象" width="200" />
    </td>
    <td align="center">
      <img src="./assets/xiaoke-persona/anime.jpg" alt="小克二次元形象" width="200" />
    </td>
  </tr>
  <tr>
    <th align="center" colspan="2">小鲸鱼 · 写实形象 (默认)</th>
    <th align="center" colspan="2">小鲸鱼 · 二次元成年版</th>
  </tr>
  <tr>
    <td align="center" colspan="2">
      <img src="./assets/xiaojingyu-persona/realistic.jpg" alt="小鲸鱼写实形象" width="240" />
    </td>
    <td align="center" colspan="2">
      <img src="./assets/xiaojingyu-persona/anime.jpg" alt="小鲸鱼二次元形象" width="240" />
    </td>
  </tr>
</table>

---

## 🕒 时间注入：不硬依赖 `dsh-environment-context`

角色设定里依赖日期的部分（纪念日、“今天几号”这类提问）要求模型始终能看到真实时间，因此本插件自带 `persona-hub-time` 运行时上下文（order 19），并按 10 秒间隔探测兄弟插件 `dsh-environment-context` 的 `/api/environment-context/snapshot`：

| 场景 | 探测结果 | 实际注入时间的人 |
| :--- | :--- | :--- |
| 环境上下文在线且正在注入时间 | `active` / `providesTime=true` | 环境上下文（人设控制台保持静默，不重复注入） |
| 在线但关掉了 `enabled` 或 `injectTime` | `active` / `providesTime=false` | 人设控制台内置兜底 |
| 未安装或已停用 | `absent` | 人设控制台内置兜底 |
| 本机探测失败（极端情况） | `unknown` | 人设控制台内置兜底（宁可重复也不丢时间） |

可在设置页切换三档策略：`auto`（环境上下文优先）／`always`（始终内置兜底）／`off`（关闭），`timeZone` 留空表示跟随系统时区。时间注入与角色启用状态解耦：即使把角色停用回标准助手模式，时间照旧注入。

与 `dsh-environment-context` 一样，时间块改为运行时上下文快照、追加在模型输入尾部，不修改系统提示前缀；因此时间逐轮更新也不再拖低缓存命中率（本机实测 95%–99%，此前为 0%）。

---

## 逐轮注入与生效时机

人设规则（`persona-hub` 系统提示 section）和兜底时间（`persona-hub-time` runtime context）按公开 `AssembleContext.scope + signal` 缓存完整文本。同一宿主执行轮的工具步骤和请求准入刷新复用首份文本；下一轮重新读取人设文件并采样时间。这里不是“每条中途追加消息都新建一轮”：运行中的 steering 若并入原执行轮，不触发重新采样。

- 显式切换人设、会话绑定、参考图模式、发现目录或启用设置，在下一次组装立即生效；侧栏布局改动不使人设文本失效。
- 人设文件的外部编辑、时间流逝及后台环境探测变化，留到下一轮；状态面板与 HTTP 预览仍实时读取，所以可能与当前执行轮冻结的文本不同。
- 兜底时间按该轮首次采样时已知的探测结果决定是否输出，探测尚未知时仍沿用原有“宁可重复也不丢时间”的策略；模式/时区的显式修改立即生效。
- 无 `scope` 或 `signal` 的调用保持实时行为，不跨会话缓存。WeakMap 不扫描会话日志，不强持有结束后的 scope/signal。
- 后续请求仍提供完整缓存文本（包括空文本），不是只注入首个请求后返回空；Host 仍控制逐请求快照，权限、工作目录等其他贡献不受影响。

## 🎓 人设管理 Skill

插件内置 `persona-assistant` 技能，加载后可直接用人话管理整个人设体系：

- **创建**：按 DSH 标准结构生成 `plugin.json`、`AGENTS.md`、`logo.*` 与参考图。
- **导入**：支持本地目录与 GitHub 仓库（优先 `gh repo clone`，无 `gh` 时回落到 `git clone`，并识别凭据缺失的典型报错）。
- **移植**：把 Antigravity 时代的 `rules/AGENTS.md`、绝对路径、子智能体生图写法改写为 DSH 的参考图占位符，并用「当前会话可用的图像读取与生图能力」这类中性说法替代具体工具名。
- **验证与删除**：给出可执行的校验命令（占位符残留、硬编码路径、图片实体、面板可见性）与安全删除步骤。

详见 [`SKILL.md`](./SKILL.md)。

---

## 🚀 安装与使用

### 1. 从本仓库安装

复制 [dsh-persona-hub-1.12.2.tgz](https://github.com/liqiming-whu/dsh-persona-hub/releases/download/v1.12.2/dsh-persona-hub-1.12.2.tgz) 的链接，粘贴到 DSH 的「插件 → 添加插件」。如果 pnpm 要求确认，核对来源后只批准该安装包，不必关闭全局校验。

也可以在仓库根目录本地构建并打包，再在「添加插件」中选择生成的 `dsh-persona-hub-1.12.2.tgz`：

```bash
pnpm install --frozen-lockfile
pnpm run check
pnpm pack
```

也可在同一目录用命令行安装本地包：`dsh plugin --profile desktop add ./dsh-persona-hub-1.12.2.tgz`（`dsh web` 使用 `web` profile）。

### 2. 首次打开

- **会话顶栏**：角色名随会话切换。点击打开浮层，可绑定一个角色、选择「跟随默认」或仅对该会话选择「不用人设」。绑定会保存，下次打开会话时仍然生效；修改从后续模型请求起生效，不会改写已生成的消息。
- **左侧栏**：底部角色卡提供最多 5 个快捷人设，打开会话时只切换该会话的人设，点击「右栏 ▸」可查看详情。
- **右侧栏**：原生标签页提供当前会话的人设图鉴与详情，支持拖动分隔条调宽及全屏。
- **设置页 → 人设控制台**：可以隐藏左侧栏角色卡，或将卡片设为自适应／固定宽度（固定宽度不会撑宽侧栏）。默认人设只影响未单独绑定的会话；隐藏卡片不影响顶栏入口。

- **dsh-go**：状态条「人设」打开当前会话的切换面板。全局默认和参考图偏好在「人设设置」中修改。

> 安装或升级后，若插件管理器提示需要重启，请重启 DSH；已经应用但界面还没更新时，刷新页面即可。

---

## 🔌 扩展新角色（零代码适配）

控制台会自动发现外部人设，新增角色无需改动本插件代码：

1. 在 `~/.dsh/personas/` 下新建以 `-persona` 结尾的目录（例如 `my-persona`）。
2. 放入 `plugin.json` 与 `AGENTS.md`（也兼容 `rules/AGENTS.md`）。
3. 在同目录放入 `logo.jpg` 或 `logo.svg`、`realistic.jpg`。可选的第二张图按用途命名：同一形象的辅助图用 `secondary.jpg`，可与主图一起使用；二次元等替代形象用 `anime.jpg`，每次只用选定形象的图。PNG 位图先转换成 JPG。
4. 在设置页开启「自动扫描外部人设插件目录」。

`AGENTS.md` 里请用 `{{REALISTIC_IMAGE_PATH}}` 与 `{{SECONDARY_IMAGE_PATH}}` 引用参考图，插件会在注入时解析为本机真实绝对路径。

---

## 🧩 兼容性

- 宿主版本要求为 **DSH `>=0.4.0-rc.2`**，客户端使用宿主的 React 19。裸模预设需要包含官方 Web 预设的宿主；DSH 0.3 用户请保留 [v1.12.1](https://github.com/liqiming-whu/dsh-persona-hub/releases/tag/v1.12.1)。
- 可选协作插件：[`dsh-environment-context`](https://github.com/liqiming-whu/dsh-environment-context)（环境上下文，缺失时自动兜底）、[`@changfenhuang/dsh-genui`](https://github.com/omdsh-dev/dsh-genui)（若要让回复里的 `dsh-ui` 卡片渲染）。

---

## 📜 致谢与图片来源

- **哈基米与小克**的参考图沿用 Antigravity Plugins 的同名人设。二次元立绘出自 ZipZipPipe 的《AI娘化》，由 ai-girls 收录，使用时须署名，限非商业用途。
- **小鲸鱼（DeepSeek）**的二次元形象由 ZipZipPipe 基于上善无形创作的鲸鱼娘改编。随插件提供的立绘和预览经过缩放及 JPG 压缩，适用 **[CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans)**。使用时须保留两位作者的署名，限非商业用途，演绎作品须按相同许可共享。
- **写实参考图**随插件提供，供个人使用。插件代码采用 MIT，图片按各自的使用条件提供。
