# 本地笔记库（Obsidian 双向兼容）

> ChatClaw 对标序列第 3 件。笔记就是你指定文件夹里的纯文本 Markdown 文件，
> Nyra 只读写整理，不锁进自己的数据库：空文件夹即新建库，已有 Obsidian 库
> 直接读，不导入、不复制。
>
> 与 `nyra kb` 的区别：kb 会把外部文档收录、复制进自己的 notes.jsonl 库
> 再检索；笔记库不复制，搜与读都就地做。查长期记忆用 `memory_search`，
> 查收进 kb 的外部文档用 `knowledge_search`，查自己的笔记用这里的
> `notes_search` / `notes_read`。

## 挂上一个笔记库

```bash
nyra notes attach ~/笔记 --name 我的笔记   # 空文件夹即新建库
nyra notes attach ~/ObsidianVault         # 已有 Obsidian 库直接读，名字默认取文件夹名
nyra notes list                            # 列出已挂的库（第一个是默认库）
nyra notes detach 我的笔记                 # 取消挂接：只删注册记录，文件夹里的笔记不动
```

注册表是 `~/.nyra/notes.json`（0600、原子写），多库可挂、首个为默认库。
挂接时文件夹必须已存在；同名或同一文件夹重复挂接都拒绝。

## 搜、读、写

```bash
nyra notes search 伺服 --limit 5            # 就地搜：标题命中 +3、标签 +2、正文 +1
nyra notes read 机器人入门                   # 按标题读全文
nyra notes read 读书笔记/机器人入门.md        # 按库内相对路径读
nyra notes new 待办清单                      # 新建一篇空笔记（只有一级标题）
nyra notes write 调试手记 --content "今天调了伺服刚性。"
nyra notes write 读书笔记/追加测试 --content "第二行" --append
nyra notes tags                             # 列出标签与篇数
nyra notes links 机器人入门                  # 出链与反向链接
```

- 搜索是确定性关键词计分，不做向量检索；默认最多 10 条，上限 20。
- 标题：frontmatter `title` → 第一个一级标题 → 文件名。
- 标签：frontmatter `tags` + 行内 `#tag`（围栏代码块里的不算，中文标点后的也算）。
- 双向链接：`[[目标]]` 与 `[[目标|别名]]`；反向链接靠全库扫描算出来，不另建索引文件。
- 写笔记：给标题写进库根目录（标题转文件名，斜杠、冒号、星号等特殊字符会被换成 `-`），
  给路径写库内指定位置（可带子目录）；`--append` 追加到已有文件末尾，不给则覆盖整篇。
  只写进已挂接的笔记库，不写库外；越出库的路径直接拒绝。
- 递归读 `.md` 文件，跳过 `.obsidian` / `.git` / `node_modules` 与隐藏目录。

## 模型工具

| 工具 | 作用 | 审批 |
|---|---|---|
| `notes_search` | 在已挂的笔记库里就地搜笔记（标题 +3、标签 +2、正文 +1） | 只读，不审批 |
| `notes_read` | 按路径或标题读一篇笔记全文 | 只读，不审批 |
| `notes_write` | 写一篇笔记（标题进库根目录，路径可带子目录；`append=true` 追加） | 与 `write_file` 同级审批 |

搜与读读的是你自己的笔记，算致命三元组第 1 条腿（接触隐私数据）；
写笔记是本地写，不走任何一条腿。标题重名时 `notes_read` 会报错并列出候选，
用路径指明是哪一篇。还没挂任何笔记库时三个工具都会报错，并告诉你先
`nyra notes attach <文件夹>`。

## 已知局限

- 搜索是关键词计分 + 确定性排序，不是向量检索（缺口 33）。
- 反向链接是全库扫描现算的，库很大时会慢；不另建索引文件是刻意为之——
  笔记库里除了你自己的 `.md` 文件，不多放任何东西。
- 只在临时 home 上验过，真机未验证。
