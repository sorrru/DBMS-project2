# mailboxd PostgreSQL 数据库设计

本版支持电影目录、评分与短评、片单、关注动态和观影日记。建表定义见 [schema.sql](../schema.sql)，旧版数据迁移见 [目录拆表](../migrations/002_normalize_catalog.sql)与[观影记录关联](../migrations/003_unified_watch_entries.sql)。

## 业务实体与拆表依据

- **作品与来源。** `works` 保存片名、发行年份和简介。`work_sources` 以作品主键为外键保存一条可选的豆瓣采集快照，包括来源 URL、简介出处、来源评分、人数和采集日。站内统计直接使用站内评分。
- **演职员。** `people` 保存个人身份，`work_credits` 将同一部作品关联至多名导演、演员和编剧，也允许同一人兼任多个角色。`GET /api/people/:id` 通过人物索引反查站内作品，按作品归并角色。同名人员可用不同身份键区分。种子以清洗后的展示名构造身份键，结合原目录的中英对照名和 200 部电影的演员、编剧快照。独立的同名人物需要来源人物 ID 才能可靠区分。
- **账户与社区。** 会话有独立生命周期。状态和评分分别用用户与作品的联合主键，站内短评以独立 ID 关联作者和点赞。片单将本体与作品成员拆开，推荐语由片单和作品共同决定。关注是账户间的有向关系。
- **站内短评与豆瓣摘录。** 保留摘录以满足示例数据要求。站内短评必须有作者并允许本人修改或删除。豆瓣摘录必须有来源，保持只读内容和独立点赞记录，并在详情页单独展示。
- **观影记录。** 日期必填，重看由用户填写，评分和短评可留空。一次提交在同一事务中保存日记及所填评分、短评，并将当前作品状态更新为「看过」。该自动更新只在新建日记时触发，编辑历史日记保留后来手动修改的状态。日记仅本人查看和编辑，所填短评出现在作品的公开短评区。同一用户可在同一天记录多次观影。

## ER 图

```mermaid
erDiagram
    USERS {
        integer id PK
        text username UK
    }
    SESSIONS {
        text token_hash PK
        integer user_id FK
    }
    WORKS {
        integer id PK
        text title
    }
    WORK_SOURCES {
        integer work_id PK, FK
        text source_url UK
    }
    PEOPLE {
        integer id PK
        text person_key UK
    }
    WORK_CREDITS {
        integer work_id PK, FK
        integer person_id PK, FK
        text role PK
    }
    TAGS {
        integer id PK
        text name UK
    }
    WORK_TAGS {
        integer work_id PK, FK
        integer tag_id PK, FK
    }
    WORK_STATUSES {
        integer user_id PK, FK
        integer work_id PK, FK
    }
    WATCH_LOGS {
        integer id PK
        integer user_id FK
        integer work_id FK
        date watched_on
        boolean is_rewatch
        smallint stars
    }
    RATINGS {
        integer user_id PK, FK
        integer work_id PK, FK
        smallint stars FK
        integer watch_log_id FK
    }
    REVIEWS {
        integer id PK
        integer user_id FK
        integer work_id FK
        integer watch_log_id FK, UK
    }
    REVIEW_LIKES {
        integer review_id PK, FK
        integer user_id PK, FK
    }
    IMPORTED_QUOTES {
        integer id PK
        integer work_id FK
        text source_key UK
        smallint stars
    }
    IMPORTED_QUOTE_LIKES {
        integer quote_id PK, FK
        integer user_id PK, FK
    }
    FOLLOWS {
        integer follower_id PK, FK
        integer followed_id PK, FK
    }
    COLLECTIONS {
        integer id PK
        integer owner_id FK
    }
    COLLECTION_WORKS {
        integer collection_id PK, FK
        integer work_id PK, FK
    }
    USERS ||--o{ SESSIONS : authenticates
    WORKS ||--o| WORK_SOURCES : has_source
    WORKS ||--o{ WORK_CREDITS : credits
    PEOPLE ||--o{ WORK_CREDITS : appears_in
    WORKS ||--o{ WORK_TAGS : categorized
    TAGS ||--o{ WORK_TAGS : labels
    USERS ||--o{ WORK_STATUSES : marks
    WORKS ||--o{ WORK_STATUSES : receives
    USERS ||--o{ WATCH_LOGS : records
    WORKS ||--o{ WATCH_LOGS : watched
    WATCH_LOGS o|--o| RATINGS : rating_source
    WATCH_LOGS o|--o| REVIEWS : publishes
    USERS ||--o{ RATINGS : rates
    WORKS ||--o{ RATINGS : rated
    USERS ||--o{ REVIEWS : writes
    WORKS ||--o{ REVIEWS : reviewed
    REVIEWS ||--o{ REVIEW_LIKES : receives
    USERS ||--o{ REVIEW_LIKES : likes
    WORKS ||--o{ IMPORTED_QUOTES : has_quotes
    IMPORTED_QUOTES ||--o{ IMPORTED_QUOTE_LIKES : receives
    USERS ||--o{ IMPORTED_QUOTE_LIKES : likes
    USERS ||--o{ FOLLOWS : follows
    USERS ||--o{ FOLLOWS : followed_by
    USERS ||--o{ COLLECTIONS : owns
    COLLECTIONS ||--o{ COLLECTION_WORKS : contains
    WORKS ||--o{ COLLECTION_WORKS : listed
```

## 字段、约束和删除规则

除下表注明可空的列，其余列均必填。单列整数 `id` 主键由 PostgreSQL 生成。除个别另注，时间戳均为 `timestamptz`，默认当前时间。

| 表                     | 字段与约束                                                                                                                                                                                                                                                              |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`                | `id integer` 主键；`username text` 唯一，限 3–32 位小写字母、数字或下划线；`password_hash text` 加盐 scrypt 派生值；`nickname text` 去空白后长 1–60；`created_at` 注册时间。                                                                                            |
| `sessions`             | `token_hash text` 主键，存 SHA-256 摘要；`user_id integer` 用户外键；`expires_at timestamptz` 无默认值，由服务端设定。                                                                                                                                                  |
| `works`                | `id integer` 主键；`title text` 非空白片名；`release_year integer` 范围 1800–2200；`synopsis text` 非空白简介。                                                                                                                                                         |
| `work_sources`         | `work_id integer` 主键兼作品外键；`source_url text` 唯一；`synopsis_origin text` 非空白简介出处；`source_rating numeric(3,1)` 范围 0–10；`source_rating_count integer` 非负；`collected_on date` 采集日。                                                               |
| `people`               | `id integer` 主键；`person_key text` 非空白唯一身份键；`name text` 非空白展示名，可重名。                                                                                                                                                                               |
| `work_credits`         | `work_id integer` 作品外键、`person_id integer` 人物外键和 `role text` 构成主键。`work_credits_supported_role` 将角色限定为 `director`、`actor`、`screenwriter`。 |
| `tags`                 | `id integer` 主键；`name text` 唯一且非空白。                                                                                                                                                                                                                           |
| `work_tags`            | `work_id integer` 及 `tag_id integer` 为外键和联合主键。                                                                                                                                                                                                                |
| `work_statuses`        | `user_id integer`、`work_id integer` 为外键和联合主键；`status text` 取 `want`、`watching` 或 `watched`。                                                                                                                                                               |
| `watch_logs`           | `id integer` 主键；`user_id integer`、`work_id integer` 为外键；`watched_on date` 限 0001–9999 年的有效日期；`is_rewatch boolean` 默认假；`stars smallint` 可空，存此次观影的选填星级，范围 1–5。                                                                             |
| `ratings`              | `user_id integer` 和 `work_id integer` 为外键和联合主键；`stars smallint` 范围 1–5；`created_at` 原始发表时间；`updated_at` 最近修改时间。接口校验输入为整数，避免数据库把数值表达式转换成整数时发生四舍五入。 可空的 `watch_log_id integer` 记录当前评分来自哪次观影。 |
| `reviews`              | `id integer` 主键；`user_id integer` 必填用户外键，发表后不可更换；`work_id integer` 作品外键；`body text` 去空白后长 1–500；`created_at`、`updated_at`。 可空且唯一的 `watch_log_id integer` 关联观影记录，每份观影记录最多一条短评。                                  |
| `review_likes`         | `review_id integer` 和 `user_id integer` 为外键与联合主键；`created_at`。触发器禁止作者给自己的短评点赞。                                                                                                                                                               |
| `imported_quotes`      | `id integer` 主键；`work_id integer` 作品外键；`body text` 去除首尾空格后非空，允许超过 500 字的历史原文；`source_key text` 唯一来源键；`source_url text` 原地址；`source_kind text` 限 `short_comment` 或 `top250_quote`；`stars smallint` 可空，仅短评可有 1–5 星的原作者评分，不参与站内统计；`created_at`、`updated_at`。                                              |
| `imported_quote_likes` | `quote_id integer` 和 `user_id integer` 为外键与联合主键；`created_at`。                                                                                                                                                                                                |
| `follows`              | `follower_id integer`、`followed_id integer` 都指向用户且构成主键，CHECK 拒绝自关注；`created_at`。                                                                                                                                                                     |
| `collections`          | `id integer` 主键；`owner_id integer` 用户外键；`name text` 去空白后长 1–100；`description text` 默认空字符串，最多 500 字；`created_at`。                                                                                                                              |
| `collection_works`     | `collection_id integer`、`work_id integer` 为外键和联合主键；`recommendation text` 默认空字符串，最多 500 字；`added_at`。                                                                                                                                              |

删除用户时，`reviews.user_id` 使用 `NOT NULL` 与 `ON DELETE CASCADE`，该用户发表的短评随之删除，短评下的所有点赞也级联删除。该用户对他人短评和豆瓣摘录的点赞、会话、关注关系、评分、状态、日记及私有写入的片单数据随账号删除。豆瓣摘录独立于站内账号。删除作品清理其依赖记录，删除片单只清理其成员。引用中的人员与标签采用 `RESTRICT`，分别需先解除演职员或标签关系。

短评通过 `(watch_log_id, user_id, work_id)` 引用同一用户、同一作品的日记。评分的组合外键还包含 `stars`，因此当前评分只能引用同星的日记。两个外键分别对应日记上的三列和四列唯一约束。虽然日记 ID 已唯一，PostgreSQL 仍需要与引用列匹配的唯一键，代价是额外的索引空间与写入开销。

[迁移 007](../migrations/007_rating_source.sql) 使用 `DEFERRABLE INITIALLY DEFERRED`。例如把 5 星改成 3 星时，服务先改日记再改评分，第一条语句后会暂时不一致。提交时两边都是 3 星即可通过，只改一边则整笔事务回滚（SQLSTATE 23503）。清空当次星级时应同时删除仍引用它的评分。重看可以有不同星级，统计只读取当前评分。独立改分会解除日记引用，保留历史星级。

旧版独立评分和短评的 `watch_log_id` 为空，迁移不推断原观影日期。删除单次日记会清除关联短评及其点赞，并撤下仍以该日记为来源的当前评分。「清除状态和记录」按当前账号与作品，在一个事务内删除所有日记、评分、短评和状态，也涵盖早期独立发表的内容。日记写入与整条清除使用同一用户和作品的事务锁，避免并发留下不完整记录。

自赞检查跨越 `review_likes` 和 `reviews`。触发器在写入或更改点赞关系时读取作者，另一个触发器禁止更改短评作者，确保已有点赞不会因作者变更成为自赞。

## 范式与主要函数依赖

下表按业务已声明的依赖分析。箭头左侧是决定属性，右侧用“其余列”指该关系的其他字段。

| 基表                   | 主要非平凡函数依赖                                                        | 候选键                       |
| ---------------------- | ------------------------------------------------------------------------- | ---------------------------- |
| `users`                | `id → username, password_hash, nickname, created_at`；`username → 其余列` | `id`、`username`             |
| `sessions`             | `token_hash → user_id, expires_at`                                        | `token_hash`                 |
| `works`                | `id → title, release_year, synopsis`                                      | `id`                         |
| `work_sources`         | `work_id → 其余列`；`source_url → 其余列`                                 | `work_id`、`source_url`      |
| `people`               | `id → person_key, name`；`person_key → id, name`                          | `id`、`person_key`           |
| `work_credits`         | 只有复合键属性。人和作品的组合可对应多个角色                              | `(work_id, person_id, role)` |
| `tags`                 | `id → name`；`name → id`                                                  | `id`、`name`                 |
| `work_tags`            | 只有复合键属性                                                            | `(work_id, tag_id)`          |
| `work_statuses`        | `(user_id, work_id) → status`                                             | `(user_id, work_id)`         |
| `watch_logs`           | `id → user_id, work_id, watched_on, is_rewatch, stars`                    | `id`                         |
| `ratings`              | `(user_id, work_id) → stars, watch_log_id, created_at, updated_at`        | `(user_id, work_id)`         |
| `reviews`              | `id → user_id, work_id, watch_log_id, body, created_at, updated_at`       | `id`                         |
| `imported_quotes`      | `id → 其余列`；`source_key → 其余列`                                      | `id`、`source_key`           |
| `review_likes`         | `(review_id, user_id) → created_at`                                       | `(review_id, user_id)`       |
| `imported_quote_likes` | `(quote_id, user_id) → created_at`                                        | `(quote_id, user_id)`        |
| `follows`              | `(follower_id, followed_id) → created_at`                                 | `(follower_id, followed_id)` |
| `collections`          | `id → owner_id, name, description, created_at`                            | `id`                         |
| `collection_works`     | `(collection_id, work_id) → recommendation, added_at`                     | `(collection_id, work_id)`   |

每个字段存单一领域值，导演、演员和标签的多值关系通过关联行表达，满足 1NF。复合关系的非键字段依赖完整的键，满足 2NF。片名、人物姓名和标签名都在各自实体维护，没有通过外键再复制描述字段的传递依赖。按照上表业务依赖，各基表的非平凡依赖由候选键决定，因此满足 BCNF，也满足 3NF。有来源的评分满足 `watch_log_id → user_id, work_id, stars`，有来源的短评满足 `watch_log_id → user_id, work_id`，在非空子集中，同一观影记录最多关联一条当前评分或短评。统计视图及 API 返回的标签、演职员数组是查询结果。

## 索引与查询

| 索引或键                                                                       | 支持的操作                                                                      |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `works_title_trgm_idx`                                                         | 用 GIN + `pg_trgm` 加速片名子串搜索。短关键词和小表可能仍由优化器选择顺序扫描。 |
| `work_sources.source_url` 唯一索引、`work_sources.work_id` 主键                | 导入时定位既有作品，并在读取目录时按作品关联来源快照。                          |
| `work_credits_work_role_idx`、`work_credits_person_idx`                        | 查作品的导演、演员和编剧，以及按人物反查作品及角色。                            |
| `tags.name` 唯一索引、`work_tags_tag_idx` 与联结表主键                         | 标签规范化、按标签找作品、按作品取标签。                                        |
| `sessions_user_idx`、`sessions_expiry_idx` 与会话主键                          | 会话归属、过期清理、摘要认证。                                                  |
| `ratings_work_idx`、`ratings_feed_idx`                                         | 按作品聚合及按作者读取评分动态。                                                |
| `reviews_work_idx`、`reviews_feed_idx`、`imported_quotes_work_idx`             | 详情按作品读短评与摘录，按作者读取站内短评动态。                                |
| 两类点赞表的主键与用户索引                                                     | 按被点赞内容读计数、判重、按用户清理。                                          |
| `follows` 主键、`follows_reverse_idx`                                          | 分别查询关注列表与粉丝列表。                                                    |
| `collections_owner_idx`、`collection_works_work_idx`、`work_statuses_work_idx` | 查询自己的片单，以及定位作品相关的成员和标记。                                  |
| `watch_logs_user_date_idx`、`watch_logs_work_idx`                              | 本人日记按观影日倒序，以及删除作品时定位记录。                                  |

个人记录接口按作品 ID 归并当前状态、当前评分、现存短评及历次观影，无须将不同数据重复存入一张物理表。只标记、只评分或只发表评论的作品一样有个人记录入口。

作品目录的分页先使用片名和标签条件选出作品 ID，再按片名及 ID 稳定排序。页数及当前页数据使用同一 SQL 语句获取，每页最多 24 部。未提供 `page` 的内部请求仍可读取完整作品列表。

动态查询先从 `follows` 取得当前用户关注的账号，合并这些账号的评分与站内短评，按原始发表时间倒序取最近 100 条。编辑保留原始发表时间，删除或取关后相应内容不会出现在下一次查询。

## 统计与一致性

`work_rating_stats` 是普通视图，按作品现场计算均分、人数和星级分布。零评分返回空均值和五个零。页面均分显示两位小数，榜单按未舍入均分、人数及作品 ID 排序。点赞数量从各自关系表现算，豆瓣的初始 10 分制评分独立展示。日记的星级记录当次观影感受，允许保留历次星级。作品评分只统计 `ratings` 中每人一条当前评分。新记录留空星级时，已有当前评分保持；显式填写或改动星级时更新当前评分。清除某条记录的星级只撤下仍来自该条记录的当前评分。

全站榜单需要聚合站内评分。当前演示规模采用即时计算，增删改评分提交后即可看到最新结果。数据扩大后，先用 `EXPLAIN (ANALYZE, BUFFERS)` 检查榜单和详情的实际开销。可接受刷新延迟时可采用物化视图，需要即时一致时可以在评分写事务中维护作品的计数、总分和星级计数，再核对汇总与源表的差异。[PostgreSQL 物化视图文档](https://www.postgresql.org/docs/17/rules-materializedviews.html)

清洗数据的作品、来源、标签、演职员和摘录在同一事务内导入。以作品来源 URL、人员身份键和摘录来源键确定身份，重复导入保留用户评分、短评、点赞与片单。授权操作在 SQL 中使用会话用户限定归属。

### 个人统计、推荐和片单写入

[统计和推荐 SQL](../src/insights.js) 均从登录会话取得用户 ID。看过状态与日记里的作品 ID 用 UNION 去重，再关联标签和演职员，按角色用 ROW_NUMBER 选参与电影数最多的三人。同名人物按 ID 区分。年度和月度按日记日期统计，重看只计显式勾选的记录。评分来自 ratings，使用 generate_series 补齐零票星级。各项独立聚合，避免多次重看和多个标签相乘。

推荐先取当前四、五星作品的导演与类型集合，通过 NOT EXISTS 排除看过、已有日记或评分的作品。按相似用户的高分支持人数降序，再按是否同导演、共同类型数、站内均分、评分人数，最后按作品 ID 升序稳定排序。没有相似用户支持且没有内容共同点的作品需站内均分至少四星才入选。最多显示六部，展示实际命中原因，不使用豆瓣来源评分。

片单新建与加入首部作品使用同一条含数据修改的 WITH 语句，外键失败时一起回滚。重复加入由联合主键和 ON CONFLICT DO NOTHING 保护。修改推荐语单独走 PATCH 并校验所有者。查询使用 LEFT JOIN，未加入返回 null，已加入而无推荐语返回空串。

### 组合查询与协同推荐

搜索保留人物、作品、片单的统一匹配。筛选模式在分页前按作品过滤，双层 NOT EXISTS 确认没有缺少的所选标签。发行年份和来源评分使用闭区间。排序键在服务端校验后交给 CASE 选择，未评分排在有评分之后，同分保留相关性、片名及 ID 顺序。旧版 tag 参数仍仅约束混合结果中的电影，新版 genres 参数切换为只看电影。片单关联使用 MATERIALIZED 固定本次查询中命中人物的名称集合。

评分表按作品 ID 自连接，同一用户对一部作品至多一条评分，因此每对用户的共同评分数无需再次去重。至少有五部共同评分、平均绝对星差不超过一星、Pearson 相关系数至少 0.5 时才认定为相似。评分恒定时相关系数为空，不计入。按作品聚合这些用户的四星及五星评价，接口只返回支持人数。共同导演与类型先分别按电影聚合，再连接到候选作品，避免按候选反复遍历演职关系。

公开用户页按用户主键查询。共同评分数只与当前会话用户比较，访客返回零。高分偏好、最近五条评分与短评、公开片单及关注计数分别查询，不返回观影日记、日期、重看字段或密码摘要。
