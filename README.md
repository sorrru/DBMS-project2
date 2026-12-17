# 新豆瓣 · DBMS 大作业二

电影评分与兴趣社区课程项目。Node.js 24 + Express + PostgreSQL 17，使用原生 HTML/JS 演示。功能包括作品搜索与标签筛选、演职员展示、观影日记、评分、短评、片单和关注动态。

## 本地启动

需要 Node.js 24、npm、Docker 和 Docker Compose。从本目录执行：

```sh
cp .env.example .env
npm ci
docker compose up -d --wait postgres
npm run db:init
npm run db:import
npm start
```

浏览器打开 [本地演示](http://127.0.0.1:3000)。网页与数据库默认只监听本机。用已有 PostgreSQL 时，先创建一个空数据库并配置 `DATABASE_URL`，确保建表账户能启用 `pg_trgm`。`db:init` 用于空库，已有库重启时跳过该步骤。导入通过来源键去重，支持再次执行。停止演示服务时按 Ctrl+C。用 `docker compose stop postgres` 停止数据库可以保留数据。

浏览作品和片单无需登录。电影列表、片名搜索和标签筛选均为每页 24 部，翻页时保留筛选条件。注册两个用户并登录后可分别演示发表短评、点赞、关注和动态。「用户」页默认只显示自己的账号。输入对方的数字 ID 精确查找后，可在结果中关注或取关。关注和粉丝名单默认折叠，可按需展开。自己的 ID 可在账号页查看。作品页的「记录观影」一次保存日期、重看标记和选填的星级、短评。已填短评公开展示，留空星级不会覆盖现有评分。保存一次观影时自动标记为「看过」。「我的记录」按电影归并状态、评分、短评和观影日记，点电影标题即可编辑。「清除状态和记录」会一并清除当前账号对该电影的状态、日记、评分和短评。首次启动站内评分为零，详情同时展示已采集的豆瓣 10 分制来源数据。

作品详情里的导演、演员和编剧姓名可点开人物主页。主页按发行年份倒序列出该人物参与的站内电影；同一部电影只列一次，并显示该人物在其中的所有已收录角色。

电影页的搜索框同时查片名、人物姓名和公开片单名称。支持忽略间隔点与空格，也可查英文名。直接匹配优先，人物搜索还接受已收录的地区译名。至少 3 个汉字的人名可按完整姓名或译名的姓氏部分比对无声调拼音。近音匹配要求至少 4 个汉字、只差一个音节且原位相同的汉字至少有两个。原有的 6–32 字符单字编辑容错同样适用。搜索命中后显示目录姓名，并带出相关电影和片单。每页 24 条。选择筛选条件或排序后仅显示匹配的电影，移除条件可恢复混合结果。可输入「库布力克」或「希治阁」体验。

地区译名参考台湾国家电影及视听文化中心《[库柏力克专题](https://www.tfai.org.tw/zh/event/detail/2c95808281cd76af0181cdf21be70006)》《[星际穿越](https://www.tfai.org.tw/en/program/movieDetail/2c9680829428366a019526e07ff80208)》和[香港电影资料馆的希治阁放映公告](https://www.info.gov.hk/gia/general/201307/25/P201307240651.htm)。

### 一键导入课程演示数据

完成 `npm run db:init` 与 `npm run db:import` 后，在本地演示库运行：

```sh
npm run db:seed-demo
```

用 `course_demo_lin` 或 `course_demo_zhou` 登录，两个课程演示账号的密码都是 `local-demo-2026`。新库导入后，高分榜有 3 部电影。《肖申克的救赎》有 5 星和 4 星两条评分，均分 4.5。登录 `course_demo_lin` 可看已关注的 `course_demo_zhou` 的评分和短评动态、已点赞的短评及两部电影的课程演示片单。整批样例在同一事务中写入，重复执行时识别演示账号并跳过。

### 升级已按旧版建表的数据库

停止旧版本应用并备份数据库，再执行：

```sh
npm run db:migrate
npm run db:import
npm start
```

迁移在一个事务内完成，保留已有作品、用户行为、片单及两类点赞。新建数据库直接运行 `db:init`，无需执行旧库迁移。

## 数据采集

本地启动可直接导入已清洗的 [200 部电影](data/movies.json)。片名、年代、导演、标签、初始评分和可用的榜单摘语来自 [豆瓣电影 Top 250](https://movie.douban.com/top250) 的前八个公开分页。每部电影至少有一条公开短评摘录。

- 已浏览器核对的 10 部电影保留原有简介和两条短评摘录。其余作品的简介从公开教育用 [Douban Movie Dataset（2025）](https://github.com/dengfuping/douban-movies-spider/blob/main/data/DATASET.md#license) 按作品 ID 匹配并保留简短节选。
- [演职员补充快照](data/credit-snapshot.json)提取自同一数据集的 `douban_top250_movies.csv`。按豆瓣作品 ID 选取现有 200 部电影，只保存 `actors` 和 `screenwriters`，每部 4–5 位演员和 1 位编剧。`db:import` 自动合并原目录与快照，保留原导演。快照只提供姓名，现有中英对照名唯一时合并中文简称。同名人物需要来源人物 ID 才能可靠区分。
- 149 部影片的短评摘录来自 [iphysresearch 的公开历史短评快照](https://github.com/iphysresearch/TOP250movie_douban/tree/master/douban_movie/data)（[BSD 2-Clause，Copyright © 2018 土豆](data/LICENSE-TOP250movie_douban.txt)）。另有 41 部在豆瓣公开短评页补采。清洗文件保留原始短评链接与小段文本。摘语和实际短评分别标为 `top250_quote` 和 `short_comment`。
- 清洗从榜单取首个发行年份并去掉地区或重映标记，将多标签、多人导演规范化。补充快照中只保留导入所需的简介、演职员和短评摘录等字段。榜单排序和评分会变化，仓库文件保留采集日的值。

```sh
npm run data:collect
npm run db:import
```

采集脚本依次读取八个分页，并按豆瓣作品 ID 合并 [目录补充数据](data/catalog-supplements.json) 和 [原 10 部浏览器样本](data/browser-samples.json)。若榜单结构变化导致无法解析，或新上榜的作品缺少具名简介来源，脚本会报错并保留现有清洗数据。

也可使用已保存的榜单 HTML 目录离线重建清洗文件，命名从 `top250-0.html` 至 `top250-175.html`，编号以 25 为步长。

```sh
npm run data:collect -- /path/to/top250-pages YYYY-MM-DD /path/to/optional-details
```

第三个参数可省略。详情文件命名为 `<豆瓣作品ID>.html`，短评文件命名为 `<豆瓣作品ID>-comments.html`。传入单个榜单 HTML 时，只重建原先的小样本，输出到 `data/movies-sample.json`。正式导入使用 `data/movies.json`。

## 片单、观影统计和推荐

已有本项目演职员版本的数据库可直接运行 `npm run db:import` 更新姓名和短评，重启服务并刷新浏览器。无需重建表。更早版本先按上文迁移。

- 登录后展开电影详情的「加入片单」，可新建片单、选择已有片单、修改推荐语或移除电影。片单详情支持按片名搜索添加。重复添加不会覆盖推荐语，要清空时留空并点击「保存推荐语」。
- 在「我的记录」点击「观影统计与推荐」。看过的电影按作品去重，观影和重看次数取自日记，评分分布按每部电影的当前评分计算。可展开每月统计，点击常看的导演或演员查看作品。
- 试给《星际穿越》打五星。推荐先看相似用户的高分支持人数，再按同导演、共同类型数、站内均分、评分人数和电影 ID 排序。无相似用户时仍能用内容匹配和站内高分推荐。没有候选时展示提示。

## 千部电影演示库（可选）

默认库保留 200 部逐片有豆瓣短评的课程样本。要检查组合搜索和协同推荐，在装好依赖且 PostgreSQL 容器运行时，另开终端，在项目根目录执行以下命令。首次创建库及建表，后续启动仅需设置连接和端口并运行 npm start。

```sh
docker compose exec -T postgres createdb -U douban douban_scale
export DATABASE_URL=postgres://douban:local_douban_dev@127.0.0.1:55432/douban_scale
export PORT=3001
npm run db:init
npm run db:scale
npm start
```

打开 [千部演示站](http://localhost:3001/#works)，原站继续使用 127.0.0.1，避免浏览器在同一主机的不同端口共享登录 Cookie。模拟账号 `sim_movie_001` 至 `sim_movie_100` 的本地演示密码是 `local-scale-2026`。脚本在一个事务内写入电影、账号和行为，重复运行识别已存在的模拟批次并跳过。脚本直接写入当前 DATABASE_URL 指定的库，模拟评分计入该库榜单，应与日常数据分开。

- 搜“李沧东”看人物和《燃烧》，或不填关键词点「科幻」「豆瓣 8 分以上」。点击「更多类型和年份」可选年代、任意起止年份及最低分。多个类型必须同时满足。点 × 单独撤回，清除筛选保留搜索词。
- 登录后打开「我的记录 → 观影统计与推荐」查看推荐理由。点击公开短评的作者或按 ID 搜索用户查看个人主页，包括公开评分、短评、片单和共同评分部数。
- 额外 800 部取自 [Douban Movie Dataset (2025)](https://github.com/dengfuping/douban-movies-spider/blob/main/data/DATASET.md) 的 [全部电影 CSV](https://github.com/dengfuping/douban-movies-spider/blob/main/data/douban_all_movies.csv)。按评分人数降序取资料完整且不重复的条目，简介取短节选，保留原片链接。年份来自来源 release_date，可能是当地上映或重映年份。采集日记录项目获取快照的日期。该数据集用于教育与研究。可用 `python3 scripts/expand.py /path/to/douban_all_movies.csv` 从相同 SHA-256 的快照重建 [扩展目录](data/extended.json)。日常导入不需要 Python 或联网。
- 新增电影没有导入豆瓣短评。每部电影由两位模拟用户各写一条标有「模拟短评」的站内示例。全部 100 个账号分 10 种类型偏好，各有 20 部交叉样本和 30 部偏好优先的电影。评分随来源均分、偏好和确定性扰动变化。账号、关注和片单均为模拟，不能据此判断真实用户偏好。

## 测试

首次创建测试库：

```sh
docker compose exec -T postgres createdb -U douban douban_test
```

运行集成测试：

```sh
TEST_DATABASE_URL=postgres://douban:local_douban_dev@127.0.0.1:55432/douban_test npm test
```

测试要求数据库名称以 `_test` 结尾，每次在随机命名的隔离 schema 建表、导入和测试，结束后清理此次 schema。详情见 [测试记录](docs/TEST_RESULTS.md)。

## 交付材料

- [作业待办](DOUBAN_TODO.md)
- [课程约束与 AI 日志模板](DOUBAN_REQUIREMENTS.md)
- [数据库设计与 ER 图](docs/DATABASE_DESIGN.md)
- [AI 使用日志](docs/AI_USAGE_LOG.md)
- [项目完成报告与核心 API](docs/PROJECT_REPORT.md)
