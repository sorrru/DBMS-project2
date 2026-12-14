代码仓库：[sorrru/DBMS-project2](https://github.com/sorrru/DBMS-project2)。项目在仓库根目录，建库、导入和启动步骤见 [README](https://github.com/sorrru/DBMS-project2/blob/main/README.md)。

# 新豆瓣项目完成报告

## 项目目标

开发一个本地运行的电影评分与兴趣社区，以 PostgreSQL 实现账号、作品检索、状态、评分、短评、片单、点赞、关注与动态，并支持演职员展示和个人观影日记。使用豆瓣少量公开作品数据演示。

## 系统设计和核心 API

系统由浏览器原生 HTML/JS、Express JSON API 和 PostgreSQL 17 组成。账号密码使用 scrypt 加盐派生，登录会话存 PostgreSQL。浏览、搜索和片单查询可由游客访问。修改个人评分、短评、标记和片单时，服务端根据会话确定操作人并在 SQL 中限定归属。

| 功能                             | 主要 API                                                                                                                                                                                                                                                        |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 注册、登录、退出、会话           | `POST /api/auth/register`、`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/auth/session`                                                                                                                                                             |
| 作品搜索、详情、标签和高分榜     | `GET /api/works?page=&q=&tag=`、`GET /api/works/:id`、`GET /api/tags`、`GET /api/ranking`                                                                                                                                                                       |
| 状态、评分、短评                 | `PUT/DELETE /api/works/:id/status`、`POST/PATCH/DELETE /api/works/:id/rating`、`POST /api/works/:id/reviews`、`PATCH/DELETE /api/reviews/:id`                                                                                                                   |
| 观影日记                         | `POST /api/works/:id/watch-logs`、`PATCH/DELETE /api/watch-logs/:id`、`GET /api/me`                                                                                                                                                                             |
| 演职员与人物主页                 | `GET /api/works/:id` 返回导演、演员和编剧；`GET /api/people/:id` 按电影返回参与角色。 |
| 统一搜索                         | `GET /api/search?q=&tag=&page=` 按相关度查电影、人物和片单，电影可通过演职员姓名命中。 |
| 片单和成员                       | `GET/POST /api/collections`、`GET/DELETE /api/collections/:id`、`PUT/DELETE /api/collections/:id/works/:workId`                                                                                                                                                 |
| 点赞、一览、关注、个人记录与动态 | `POST/DELETE /api/reviews/:id/likes`、`POST/DELETE /api/imported-quotes/:id/likes`、`GET /api/users?id=`（按数字 ID 精确查找，省略则仅返回登录者，访客为空）、`POST/DELETE /api/users/:id/follow`、`GET /api/me`、`GET /api/me/connections`、`GET /api/me/feed` |

作品页把观影日期、重看标记与选填的评分和短评合并为一次提交，保存时自动标记为「看过」。个人记录按电影归并状态、评分、短评和各次日记，可点开编辑，也能一次清除当前帐号对该电影的日记、状态、评分和短评。日期是项目提供的观影记录字段，作业要求的是评分、短评及各自的增改删，以及每位用户对一部作品仅有一条有效评分。

## PostgreSQL 设计要点

作品目录与来源快照分表，导演和演员通过关联表建模。站内短评与豆瓣摘录分别记录，删除用户时级联删除其短评。复合主键与 CHECK 保证评分和关注等关系有效，跨表触发器拒绝短评作者自赞。站内均分、人数、星级分布和点赞数即时计算，豆瓣来源评分单独展示。[数据库设计](https://github.com/sorrru/DBMS-project2/blob/main/docs/DATABASE_DESIGN.md)

### 执行计划实测

在已导入 200 部电影的 PostgreSQL 17 演示库，用 `EXPLAIN (ANALYZE, BUFFERS)` 实际执行两条查询。人物查询先从《肖申克的救赎》的导演关系取得人物 ID，再按该 ID 反查 `work_credits`。

| 查询 | 计划中的主要节点 | 返回行数 | 共享缓冲命中 | 执行时间 |
| --- | --- | ---: | ---: | ---: |
| `WHERE title ILIKE '%肖申克%'`，按片名和 ID 排序 | `Bitmap Index Scan` 使用 `works_title_trgm_idx`，再按匹配位置读表 | 1 | 10 | 0.118 ms |
| 按人物 ID 查询作品和角色 | `Index Scan` 使用 `work_credits_person_idx`，定位导演的子查询使用 `work_credits_work_role_idx` | 4 条角色关系 | 10 | 0.050 ms |

以上耗时是单次数据库查询的观测值。小表和短关键词也可能选顺序扫描。复现时可在相同数据量下对比计划节点、实际行数和缓冲区统计。

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, title FROM works
WHERE title ILIKE '%肖申克%' ORDER BY title, id;

EXPLAIN (ANALYZE, BUFFERS)
SELECT wc.work_id, wc.role FROM work_credits wc
WHERE person_id = (
    SELECT person_id FROM work_credits
    JOIN works ON works.id = work_credits.work_id
    WHERE works.title = '肖申克的救赎' AND role = 'director'
    LIMIT 1
);
```

## AI 使用过程

原始提示词、产出、修改人和人工确认记录见 [AI 使用日志](https://github.com/sorrru/DBMS-project2/blob/main/docs/AI_USAGE_LOG.md)。以下按实际开发记录总结。

| 日志编号 | AI 工作与处理结果                                                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AI-001   | 核对 7 页作业说明，整理 PostgreSQL、测试、交付和 AI 留档要求，生成待办与约束文件。                                                                                                         |
| AI-002   | 拟定第一版数据库，编写数据采集与导入、API、极简网页和测试。初版导入遗漏简介来源，作品接口还把 PostgreSQL `DATE` 序列化成可能跨日的时间戳。随后补齐简介来源和纯日期输出，并用集成测试核对。 |
| AI-003   | 按本人审阅意见调整模型、迁移旧库并更新 API 和演示页。以包含原评分、短评、两类点赞和片单成员的隔离库复核迁移效果。                                                                          |
| AI-004   | 记录本人对新版数据库设计的审阅通过，整理报告与提交核对。                                                                                                                                   |
| AI-005   | 按本人对样本规模的反馈，将榜单样本扩至 10 部，从公开详情和短评页补齐来源，再核对导入结果。                                                                                                 |
| AI-006   | 按本人提出的交互要求，将日期、选填的评分和短评合并为一次观影记录，验证关联保存、旧数据兼容和事务回滚。                                                                                     |
| AI-007   | 按本人提出的关注流程补充用户 ID 搜索、结果中的关注与取关，以及测试。                                                                                                                       |
| AI-012   | 核对作业 PDF 的数量要求，逐页抓取豆瓣 200 部电影并合并可追溯的简介与公开短评，验证完整导入。                                                                                               |
| AI-013   | 为电影浏览、搜索和标签筛选补充分页并增加自动测试。 |
| AI-014   | 记录本人对最新版数据库设计的审阅通过，并按复测结果将清单中的用例数更新为 18 项。 |
| AI-016   | 按本人指定的范围补充 200 部电影的演员和编剧，复用演职员关系构建人物主页并验证旧库升级。 |
| AI-017   | 按本人确定的收尾顺序整理真实查询计划和评分验证，实现课程演示数据导入，并从干净副本复测。 |
| AI-018   | 本人确认演职员与人物主页，以及数据库验证、演示数据和交付材料的两轮更新。 |

本人在设计审阅中提出拆出作品来源及导入摘录，让站内短评的作者必填；将多人导演和演员改为关联结构，补充观影日记；要求用数据库约束拦截短评作者自赞，并补上函数依赖、ER 键和级联说明。本人确认了这些修改后的设计。代码、迁移脚本和自动测试由 AI 根据意见实现，本次日志记录的人工贡献是设计审阅、改动意见和最终设计确认。

## 测试结果

从不含 `.env` 和 `node_modules/` 的干净源码副本按锁文件安装依赖，在 PostgreSQL 17 隔离库建表并导入 200 部电影和 324 条来源文本。另用独立测试库跑完 **19 项自动测试**，0 失败、0 跳过。旧库迁移另用隔离数据验证原评分、两类点赞、导演关联与片单成员得到保留。[测试记录](https://github.com/sorrru/DBMS-project2/blob/main/docs/TEST_RESULTS.md)

新增统一搜索及容错后，在隔离 PostgreSQL 测试库重跑 **22 项**，全部通过。新增用例覆盖人物、电影和片单混合排序、多人多角色结果去重、标签筛选、分页、姓名分隔符、单字误差、同音近音、地区译名和精确结果优先。

新建演示库可通过 `npm run db:seed-demo` 一次导入两个演示账号。连续执行两次后仍只有 4 条评分和观影日记、4 条短评、1 条关注、1 条点赞和含两部电影的演示片单。API 核对了登录、关注动态、已点赞短评、片单内容和三部电影的榜单排序。

### 评分增、改、删的验证

在隔离测试库中，Alice 和 Bob 分别给电影 A 评分，Bob 另外给电影 B 打 3 星作为榜单对照。每次操作后立即读取电影 A 的详情与站内榜单。星级分布依次为 1 至 5 星的人数。

| 操作 | 手算结果 | API 实际结果（均分、人数、分布） |
| --- | --- | --- |
| Alice 新增 5 星，Bob 新增 3 星 | `(5 + 3) / 2 = 4` | `4`、`2`、`[0, 0, 1, 0, 1]`，A 排在 B 前 |
| Alice 将 5 星改为 2 星 | `(2 + 3) / 2 = 2.5` | `2.5`、`2`、`[0, 1, 1, 0, 0]`，B 排在 A 前 |
| Bob 删除电影 A 的 3 星 | `2 / 1 = 2` | `2`、`1`、`[0, 1, 0, 0, 0]` |

同一账号重复打分返回 HTTP 409，提交 6 星返回 HTTP 400。统计来自每人每部电影唯一的有效评分记录，新增、更新或删除提交后即时查询。[测试 T04](https://github.com/sorrru/DBMS-project2/blob/main/docs/TEST_RESULTS.md)

## 遇到的问题及处理

作业 PDF 要求采集少量公开数据，并列出了每部作品的必备字段。此次扩充选取 200 部电影。脚本直接抓取豆瓣榜单八页，并以豆瓣 ID 关联公开教育数据快照及经浏览器核对的条目。清洗后每部电影均有名称、年份、导演、类型标签、简介、来源初始评分及至少一条示例短评。最终数据包含 27 个标签、566 条作品标签关联、210 条公开短评摘录与 114 条榜单摘语。完整来源说明见 [数据采集](https://github.com/sorrru/DBMS-project2/blob/main/README.md#数据采集)。
