# 文件批处理（计划式）

大量文件批处理走「扫描 → 出计划 → dry-run 预览 → 执行 →
复核」，不直接批量改名/移动。实现在 `src/fileBatch.ts`
（第 146 批，core 先行，未接 CLI/工具/网关）。

- `scanFiles(root)`：有界扫描（默认上限 10000 文件、深度
  16），不跟随符号链接（跳过明示），隐藏文件默认跳过，
  截断明示 `truncated`。
- `findDuplicates(files)`：先按大小分组、只对同大小文件算
  sha256；保留建议确定性（路径最短、再字典序），报浪费字节。
- `planRename(scan, rule)`：find/replace、prefix/suffix、
  序号重命名、小写扩展名；无变化不进计划。
- `planArchive(scan, {by, destDir})`：按扩展名/月份/大小
  分桶移入归档目录。
- `planDedup(scan, groups, {action})`：`report` 只报告；
  `quarantine` 把非保留副本移入隔离目录（保留相对路径）；
  `delete` 明示拒绝——默认不真删。
- 计划带冲突清单（目标互撞/目标已存在/新名非法）与指纹；
  `previewPlanMarkdown` 出 dry-run 预览。
- `executePlan(plan)` 默认 dry-run 不改动；真执行时有冲突
  整单拒绝，逐项复核源大小/哈希（计划后变化中止该项）、
  不覆盖已存在目标，移动后复核目标对账与源已移走。
  跨文件系统（EXDEV）走复制校验（第 162 批）：复制到目标
  目录独占临时文件、fsync 后哈希与源对账、一致才落位并
  按源权限位、最后删源；任一步失败清临时文件且源不动，
  落位后删源失败明示两处都在。`forceCopyVerify` 可强制
  走复制路径（同盘验证用）。

- `findNearDuplicates(files, {threshold})`（第 163 批）：
  内容级近似去重。文本按 4 词 shingle（小写、字母数字串
  为词、CJK 单字为词）的 Jaccard 相似度找改了几处的
  近似副本，默认阈值 0.8；倒排索引只比对共享 shingle
  的候选对，字节完全相同标 `exact`。有界（参与 ≤2000
  文件、单文件 ≤1MiB），过大/含 NUL 疑似二进制/词数
  不足进 `skipped` 明示。只报告分组（链式并组报组内
  最低相似度），不出处置计划——近似≠可删，处置逐组
  确认；`previewNearDuplicatesMarkdown` 出报告。

- `findBinaryNearDuplicates(files, {threshold})`（第 165
  批）：二进制近似去重。8 字节 shingle FNV 哈希集合的
  Jaccard 相似度找改了几处字节的近似副本，默认阈值
  0.8；窗口过多加大步长采样。有界（参与 ≤2000、单
  文件 64B..8MiB），过小/过大进 `skipped` 明示。不是
  感知哈希：重编码/缩放后的图片查不出来。只报告分组。

只读接线（第 164/165 批）：`nyra inspect files <dir>
[--prefix <p>] [--near] [--binary] [--threshold <0..1>]`
扫描 + 重复组 + 可选重命名 dry-run + 文本/二进制近似
去重报告，绝不执行；`--threshold` 须与 `--near` 或
`--binary` 同用，非法值明示拒绝。

残余：工具/网关接线、真删与回收站、图片感知哈希
相似未做。
