const root = document.querySelector("#view");
const notice = document.querySelector("#notice");
const account = document.querySelector("#account");
const statusNames = { want: "想看", watching: "在看", watched: "看过" };
const creditRoles = { director: "导演", actor: "演员", screenwriter: "编剧" };
let currentUser = null;

function element(tag, ...children) {
  const node = document.createElement(tag);
  node.append(...children);
  return node;
}

function link(text, route) {
  const anchor = element("a", text);
  anchor.href = `#${route}`;
  return anchor;
}

async function api(path, method = "GET", data) {
  const response = await fetch(`/api${path}`, {
    method,
    ...(data === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }),
  });
  const payload = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(payload.error);
  return payload;
}

function action(run) {
  return async (event) => {
    event.preventDefault();
    notice.textContent = "";
    try {
      await run();
    } catch (error) {
      notice.textContent = error.message;
    }
  };
}

function button(text, run) {
  const control = element("button", text);
  control.type = "button";
  control.addEventListener("click", action(run));
  return control;
}

function input(name, type = "text", value = "") {
  const field = document.createElement("input");
  Object.assign(field, { name, type, value, required: true });
  return field;
}

function select(name, choices, selected) {
  const field = element("select");
  field.name = name;
  for (const [key, text] of choices) {
    field.add(new Option(text, key, false, String(key) === String(selected)));
  }
  return field;
}

function form(caption, fields, run) {
  const panel = element(
    "form",
    ...fields.map(([name, field]) => element("label", name, field)),
  );
  const submit = element("button", caption);
  panel.append(submit);
  panel.addEventListener(
    "submit",
    action(async () => {
      submit.disabled = true;
      try {
        await run(Object.fromEntries(new FormData(panel)));
      } finally {
        submit.disabled = false;
      }
    }),
  );
  return panel;
}

function mutation(path, method, data) {
  return async () => {
    await api(path, method, data);
    await render();
  };
}

function workCard(work) {
  return element(
    "article",
    element("h3", link(work.title, `work/${work.id}`)),
    element(
      "p",
      `${work.release_year} · ${work.director} · ${work.tags.join("、")}`,
    ),
    element(
      "p",
      `站内 ${work.average_rating ?? "暂无评分"}（${work.rating_count} 人）｜豆瓣 ${work.source_rating} / 10`,
    ),
  );
}

function worksRoute(filters, page) {
  const params = new URLSearchParams(filters);
  params.set("page", page);
  return `works?${params}`;
}

const resultTypeNames = { work: "电影", person: "人物", collection: "片单" };

function searchCard(result) {
  const details = [resultTypeNames[result.type]];
  if (result.type === "work") {
    details.push(
      result.release_year,
      result.tags.join("、"),
      "豆瓣 " + result.source_rating,
      "站内 " +
        (result.average_rating ?? "暂无评分") +
        "（" +
        result.rating_count +
        " 人）",
    );
    for (const credit of result.matching_credits) {
      details.push(`${creditRoles[credit.role]} ${credit.name}`);
    }
  } else if (result.type === "collection") {
    details.push(result.nickname);
  }
  const card = element(
    "article",
    element("h3", link(result.title, `${result.type}/${result.id}`)),
    element("p", details.join(" · ")),
  );
  if (result.description) card.append(element("p", result.description));
  return card;
}

function movieFilters(view, filters, tags) {
  const search = input("q", "search", filters.get("q") ?? "");
  search.required = false;
  search.maxLength = 100;
  const genreIds = new Set(filters.get("genres")?.split(",") ?? []);
  const controls = element("div");
  const active = element("div");
  const sort = select(
    "sort",
    [
      ["", "默认排序"],
      ["new", "最新上映"],
      ["old", "最早上映"],
      ["douban", "豆瓣高分"],
      ["site", "站内高分"],
      ["popular", "站内评分人数最多"],
    ],
    filters.get("sort") ?? "",
  );
  const apply = (changes = {}) => {
    const next = new URLSearchParams(filters);
    for (const [key, value] of Object.entries({
      q: search.value.trim(),
      sort: sort.value,
      ...changes,
    }))
      if (value) next.set(key, value);
      else next.delete(key);
    location.hash = worksRoute(next, 1);
  };
  const toggle = (id) => {
    if (genreIds.has(id)) genreIds.delete(id);
    else genreIds.add(id);
    apply({ genres: [...genreIds].join(",") });
  };
  const tagButton = (tag) => button(tag.name, () => toggle(String(tag.id)));
  for (const tag of tags.filter((t) => genreIds.has(String(t.id))))
    active.append(button(tag.name + " ×", () => toggle(String(tag.id))));
  const from = filters.get("from"),
    to = filters.get("to"),
    min = filters.get("min");
  if (from || to)
    active.append(
      button(`${from || "不限"} 至 ${to || "至今"} ×`, () =>
        apply({ from: "", to: "" }),
      ),
    );
  if (min)
    active.append(button(`豆瓣 ${min} 分及以上 ×`, () => apply({ min: "" })));
  const constrained = active.childElementCount || sort.value;
  if (constrained)
    active.append(
      button("清除筛选", () =>
        apply({ genres: "", from: "", to: "", min: "", sort: "" }),
      ),
    );
  const available = tags.filter((t) => !genreIds.has(String(t.id)));
  const common = ["科幻", "喜剧", "爱情", "悬疑", "动画", "动作"];
  const optional = (name, value, lo, hi, step) =>
    Object.assign(input(name, "number", value ?? ""), {
      required: false,
      min: lo,
      max: hi,
      step,
    });
  const range = form(
    "应用",
    [
      ["从哪年", optional("from", from, 1800, 2200, 1)],
      ["到哪年", optional("to", to, 1800, 2200, 1)],
      ["豆瓣最低分", optional("min", min, 0, 10, 0.1)],
    ],
    (data) => apply(data),
  );
  controls.append(
    ...available.filter((t) => common.includes(t.name)).map(tagButton),
  );
  if (!min) controls.append(button("豆瓣 8 分以上", () => apply({ min: "8" })));
  const more = element(
    "details",
    element("summary", "更多类型和年份"),
    element("p", "多选类型时，电影需同时符合所选类型。"),
    ...available.filter((t) => !common.includes(t.name)).map(tagButton),
    element(
      "p",
      ...[1980, 1990, 2000, 2010, 2020].map((year) =>
        button(year + " 年代", () => apply({ from: year, to: year + 9 })),
      ),
    ),
    range,
  );
  sort.addEventListener("change", () => apply());
  view.append(
    element("h2", "电影"),
    form(
      "搜索",
      [
        [constrained ? "电影或演职员" : "电影、人物或片单", search],
        ["排序", sort],
      ],
      () => apply(),
    ),
    active,
    controls,
    more,
  );
  if (constrained)
    view.append(
      element("p", "仅显示符合全部条件的电影。清除筛选可同时查找人物和片单。"),
    );
}

async function works(view, _id, params) {
  const filters = new URLSearchParams();
  for (const key of ["q", "genres", "from", "to", "min", "sort"]) {
    const value = params.get(key)?.trim();
    if (value) filters.set(key, value);
  }
  if (params.has("tag") && !filters.has("genres"))
    filters.set("genres", params.get("tag"));
  const page = params.get("page") ?? "1";
  const searching = filters.size > 0;
  movieFilters(view, filters, await api("/tags"));
  const resultParams = new URLSearchParams(filters);
  resultParams.set("page", page);
  const results = await api(
    `/${searching ? "search" : "works"}?${resultParams}`,
  );
  if (!results.items.length) {
    view.append(element("p", searching ? "没有匹配的结果" : "没有匹配的电影"));
    return;
  }
  const navigation = element(
    "nav",
    element(
      "span",
      `共 ${results.total} ${searching ? "条结果" : "部电影"} · 第 ${results.page} / ${results.totalPages} 页`,
    ),
  );
  navigation.setAttribute(
    "aria-label",
    searching ? "搜索结果分页" : "电影分页",
  );
  if (results.page > 1)
    navigation.append(link("上一页", worksRoute(filters, results.page - 1)));
  if (results.page < results.totalPages)
    navigation.append(link("下一页", worksRoute(filters, results.page + 1)));
  view.append(
    navigation,
    ...results.items.map(searching ? searchCard : workCard),
  );
}

function watchForm(caption, method, path, entry = {}) {
  const review = element("textarea");
  Object.assign(review, {
    name: "review",
    value: entry.review?.body ?? "",
    maxLength: 500,
    rows: 3,
  });
  const today = new Intl.DateTimeFormat("sv-SE").format(new Date());
  const stars = select(
    "stars",
    [["", "不评分"], ...[1, 2, 3, 4, 5].map((value) => [value, `${value} 星`])],
    entry.stars ?? "",
  );
  const panel = form(
    caption,
    [
      ["观影日期", input("watched_on", "date", entry.watched_on ?? today)],
      [
        "重看",
        select(
          "is_rewatch",
          [
            ["false", "否"],
            ["true", "是"],
          ],
          String(entry.is_rewatch ?? false),
        ),
      ],
      ["星级（选填）", stars],
      ["短评（选填，填写后公开）", review],
    ],
    (data) =>
      mutation(path, method, {
        watched_on: data.watched_on,
        is_rewatch: data.is_rewatch === "true",
        stars: data.stars === "" ? null : Number(data.stars),
        review: data.review.trim() || null,
      })(),
  );
  panel.classList.add("watch-form");
  return panel;
}

function statusControls(workId, status, hasRecord = status !== null) {
  const path = `/works/${workId}/status`;
  const controls = element(
    "div",
    form(
      "保存状态",
      [["状态", select("status", Object.entries(statusNames), status)]],
      (data) => mutation(path, "PUT", data)(),
    ),
  );
  if (hasRecord) {
    controls.append(
      button("清除状态和记录", async () => {
        if (window.confirm("清除这部电影的状态、观影日记、评分和短评？")) {
          await mutation(path, "DELETE")();
        }
      }),
    );
  }
  return controls;
}

function reviewEditor(review) {
  const path = `/reviews/${review.id}`;
  const field = element("textarea");
  Object.assign(field, {
    name: "body",
    value: review.body,
    maxLength: 500,
    required: true,
    rows: 3,
  });
  return [
    form("修改短评", [["内容", field]], (data) =>
      mutation(path, "PATCH", data)(),
    ),
    button("删除短评", mutation(path, "DELETE")),
  ];
}

function workCreditLinks(credits) {
  const groups = [];
  for (const [role, label] of Object.entries(creditRoles)) {
    const people = credits.filter((credit) => credit.role === role);
    if (!people.length) continue;
    const row = element("p", `${label}：`);
    people.forEach((person, index) => {
      if (index > 0) row.append("、");
      row.append(link(person.name, `person/${person.person_id}`));
    });
    groups.push(row);
  }
  return groups;
}

async function personDetail(view, id) {
  const person = await api(`/people/${id}`);
  view.append(element("h2", person.name), element("h3", "站内电影"));
  if (!person.works.length) {
    view.append(element("p", "暂无站内电影"));
    return;
  }
  view.append(
    element(
      "ul",
      ...person.works.map((work) =>
        element(
          "li",
          link(work.title, `work/${work.id}`),
          ` · ${work.release_year} · ${work.roles.map((role) => creditRoles[role]).join("、")}`,
        ),
      ),
    ),
  );
}

function reviewStars(stars) {
  if (!stars) return [];
  const score = element("span", "★".repeat(stars) + "☆".repeat(5 - stars));
  score.className = "review-stars";
  score.setAttribute("role", "img");
  score.setAttribute("aria-label", `作者评分 ${stars} 星`);
  score.title = `作者评分 ${stars} 星`;
  return [score];
}

async function workDetail(view, id) {
  const work = await api(`/works/${id}`);
  view.append(
    element("h2", work.title),
    element("p", `${work.release_year} · ${work.tags.join("、")}`),
    element("p", work.synopsis),
    ...workCreditLinks(work.credits),
    element(
      "p",
      `站内平均 ${work.average_rating ?? "暂无评分"}，共 ${work.rating_count} 人；豆瓣来源 ${work.source_rating} / 10`,
    ),
    element(
      "p",
      work.star_counts
        .map((count, index) => `${index + 1} 星 ${count} 人`)
        .join(" · "),
    ),
  );

  if (currentUser) {
    view.append(statusControls(id, work.my_status), await collectionPicker(id));
    const entry = element(
      "article",
      element("h3", "记录观影"),
      watchForm("保存观影记录", "POST", `/works/${id}/watch-logs`),
    );
    if (work.my_stars) {
      const current = element("p", `我的当前评分：${work.my_stars} 星`);
      if (work.my_rating_watch_log_id)
        current.append(" · ", link("编辑观影记录", `record/${id}`));
      else
        current.append(
          " ",
          button("删除当前评分", mutation(`/works/${id}/rating`, "DELETE")),
        );
      entry.append(current);
    }
    view.append(entry);
  }

  view.append(element("h3", "短评"));
  for (const review of work.reviews) {
    const card = element(
      "article",
      element(
        "p",
        link(review.nickname, "people/" + review.user_id),
        review.stars && !review.watch_log_id ? " · 当前评分" : "",
        ...reviewStars(review.stars),
      ),
      element("p", review.body),
    );
    card.append(element("p", `${review.like_count} 人觉得有用`));
    if (currentUser?.id === review.user_id) {
      if (review.watch_log_id) {
        card.append(link("编辑观影记录", `record/${id}`));
      } else {
        card.append(...reviewEditor(review));
      }
    } else if (currentUser) {
      card.append(
        button(
          review.liked ? "取消点赞" : "有用",
          mutation(
            `/reviews/${review.id}/likes`,
            review.liked ? "DELETE" : "POST",
          ),
        ),
      );
    }
    view.append(card);
  }
  if (work.imported_quotes.length) view.append(element("h3", "豆瓣摘录"));
  for (const quote of work.imported_quotes) {
    const source = element(
      "a",
      quote.source_kind === "top250_quote" ? "豆瓣榜单摘语" : "豆瓣短评原链接",
    );
    source.href = quote.source_url;
    const body = element("p", quote.body);
    body.className = "imported-quote";
    const card = element(
      "article",
      element("p", source, ...reviewStars(quote.stars)),
      body,
      element("p", `${quote.like_count} 人觉得有用`),
    );
    if (currentUser) {
      card.append(
        button(
          quote.liked ? "取消点赞" : "有用",
          mutation(
            `/imported-quotes/${quote.id}/likes`,
            quote.liked ? "DELETE" : "POST",
          ),
        ),
      );
    }
    view.append(card);
  }
}

async function accountView(view) {
  if (currentUser) {
    view.append(
      element("h2", currentUser.nickname),
      element("p", `我的用户 ID：${currentUser.id}`),
      button("退出登录", async () => {
        await api("/auth/logout", "POST");
        await render();
      }),
    );
    return;
  }
  const accountFields = () => [
    ["用户名", input("username")],
    ["密码", input("password", "password")],
  ];
  view.append(
    element("h2", "账号"),
    form("登录", accountFields(), async (data) => {
      await api("/auth/login", "POST", data);
      location.hash = "works";
    }),
    form(
      "注册",
      [...accountFields(), ["昵称", input("nickname")]],
      async (data) => {
        await api("/auth/register", "POST", data);
        notice.textContent = "注册成功，请登录。";
      },
    ),
  );
}

function collectionLink(collection) {
  return link(collection.name, `collection/${collection.id}`);
}

async function collections(view) {
  const lists = await api("/collections");
  view.append(element("h2", "片单"));
  if (currentUser) {
    const description = input("description");
    description.required = false;
    view.append(
      form(
        "创建片单",
        [
          ["名称", input("name")],
          ["简介", description],
        ],
        (data) => mutation("/collections", "POST", data)(),
      ),
    );
  }
  for (const collection of lists) {
    view.append(
      element(
        "article",
        element("h3", collectionLink(collection)),
        element(
          "p",
          link(collection.nickname, "people/" + collection.owner_id),
          " · " + collection.description,
        ),
      ),
    );
  }
}

const recommendationChanges =
  typeof BroadcastChannel === "function"
    ? new BroadcastChannel("douban-recommendations")
    : null;
recommendationChanges?.addEventListener("message", ({ data }) => {
  for (const area of root.querySelectorAll(".recommendation")) {
    if (area.dataset.path === data.path)
      area.dispatchEvent(new CustomEvent("saved", { detail: data.text }));
  }
});

function membershipControls(collectionId, workId, text, update = mutation) {
  const path = `/collections/${collectionId}/works/${workId}`;
  const area = element("div");
  area.className = "recommendation";
  area.dataset.path = path;
  area.addEventListener("saved", (event) => {
    text = event.detail;
    if (!area.querySelector("form")) show("已同步");
  });
  const edit = button("编辑推荐语", () => {
    const field = input("recommendation", "text", text);
    field.required = false;
    const editor = form("保存推荐语", [["推荐语", field]], async (data) => {
      field.readOnly = cancel.disabled = true;
      try {
        await api(path, "PATCH", data);
      } catch (error) {
        field.readOnly = cancel.disabled = false;
        feedback.textContent = error.message;
        return;
      }
      text = data.recommendation.trim();
      show(text ? "已保存" : "已清空");
      edit.focus();
      recommendationChanges?.postMessage({ path, text });
    });
    const cancel = button("取消", () => {
      show();
      edit.focus();
    });
    const feedback = element("span");
    feedback.setAttribute("role", "alert");
    editor.append(cancel, feedback);
    area.replaceChildren(editor);
    field.focus();
  });
  edit.className = "edit-recommendation";
  function show(message) {
    area.replaceChildren(element("span", text || "暂无推荐语"), edit);
    if (message) {
      const status = element("small", "　" + message);
      status.setAttribute("role", "status");
      area.append(status);
      setTimeout(() => status.remove(), 2500);
    }
  }
  show();
  return [area, button("移出片单", update(path, "DELETE"))];
}

async function collectionPicker(workId) {
  const lists = await api(`/me/collections/${workId}`);
  const joined = lists.filter((c) => c.recommendation !== null);
  const panel = element(
    "details",
    element("summary", `加入片单 · 已加入 ${joined.length} 个`),
  );
  panel.className = "collection-picker";
  // Refresh just this picker so an unfinished diary stays intact.
  const update = (path, method, data) => async () => {
    await api(path, method, data);
    const fresh = await collectionPicker(workId);
    fresh.open = true;
    panel.replaceWith(fresh);
  };
  for (const list of joined) {
    panel.append(
      element(
        "article",
        collectionLink(list),
        ...membershipControls(list.id, workId, list.recommendation, update),
      ),
    );
  }
  const choices = lists
    .filter((c) => c.recommendation === null)
    .map((c) => [c.id, c.name]);
  const optionalText = () =>
    Object.assign(input("recommendation"), { required: false });
  if (choices.length)
    panel.append(
      form(
        "加入片单",
        [
          ["我的片单", select("list", choices)],
          ["推荐语（选填）", optionalText()],
        ],
        ({ list, recommendation }) =>
          update(`/collections/${list}/works/${workId}`, "PUT", {
            recommendation,
          })(),
      ),
    );
  panel.append(
    form(
      "新建并加入",
      [
        ["新片单名称", input("name")],
        ["推荐语（选填）", optionalText()],
      ],
      (data) => update("/collections", "POST", { ...data, work_id: workId })(),
    ),
  );
  return panel;
}

async function collectionDetail(view, id) {
  const collection = await api(`/collections/${id}`);
  const owner = currentUser?.id === collection.owner_id;
  view.append(
    element("h2", collection.name),
    element("p", collection.description),
    element(
      "p",
      link(collection.nickname, "people/" + collection.owner_id),
      " · " + new Date(collection.created_at).toLocaleDateString("zh-CN"),
    ),
  );
  if (owner) {
    const results = element("div");
    const existing = new Set(collection.works.map((w) => w.work_id));
    async function findMovies(q, page = 1) {
      const data = await api("/works?" + new URLSearchParams({ q, page }));
      results.replaceChildren();
      if (!data.total) results.append("未找到电影");
      for (const movie of data.items) {
        results.append(
          element(
            "p",
            link(movie.title, "work/" + movie.id),
            " · " + movie.release_year + "　",
            existing.has(movie.id)
              ? "已加入"
              : button(
                  "加入",
                  mutation(`/collections/${id}/works/${movie.id}`, "PUT"),
                ),
          ),
        );
      }
      if (page > 1)
        results.append(button("上一页", () => findMovies(q, page - 1)));
      if (page < data.totalPages)
        results.append(button("下一页", () => findMovies(q, page + 1)));
    }
    view.append(
      form("搜索电影", [["按片名添加", input("q")]], ({ q }) => findMovies(q)),
      results,
      button("删除片单", async () => {
        if (!window.confirm("确定删除整个片单？")) return;
        await api(`/collections/${id}`, "DELETE");
        location.hash = "collections";
      }),
    );
  }
  for (const work of collection.works) {
    const row = element("article", link(work.title, `work/${work.work_id}`));
    if (owner)
      row.append(...membershipControls(id, work.work_id, work.recommendation));
    else if (work.recommendation) row.append(element("p", work.recommendation));
    view.append(row);
  }
}

async function people(view, id) {
  const idField = input("id", "text", id ?? "");
  idField.inputMode = "numeric";
  view.append(
    element("h2", "用户"),
    form("搜索", [["用户 ID", idField]], ({ id: value }) => {
      const trimmed = value.trim();
      const number = Number(trimmed);
      if (!/^\d+$/.test(trimmed) || number < 1 || number > 2147483647) {
        throw new Error("请输入有效的数字用户 ID");
      }
      location.hash = `people/${number}`;
    }),
  );
  if (id)
    view.append(link(currentUser ? "返回我的账号" : "返回用户页", "people"));
  const [users, connections] = await Promise.all([
    api(id ? `/users?${new URLSearchParams({ id })}` : "/users"),
    currentUser ? api("/me/connections") : null,
  ]);
  if (connections) {
    for (const [label, members] of [
      ["关注", connections.following],
      ["粉丝", connections.followers],
    ]) {
      const rows = members.map((user) =>
        element(
          "li",
          link(`${user.nickname} · ID ${user.id}`, `people/${user.id}`),
        ),
      );
      view.append(
        element(
          "details",
          element("summary", `${label}（${members.length}）`),
          rows.length ? element("ul", ...rows) : element("p", `暂无${label}`),
        ),
      );
    }
  }
  if (!users.length) {
    view.append(
      id
        ? element("p", `未找到 ID 为 ${id} 的用户`)
        : link("登录后查看自己的账号", "account"),
    );
  }
  for (const user of users) {
    const row = element(
      "article",
      `${user.nickname}（${user.username}） · ID ${user.id}`,
    );
    if (connections && user.id !== currentUser.id) {
      const following = connections.following.some(
        (person) => person.id === user.id,
      );
      row.append(
        " ",
        button(
          following ? "取消关注" : "关注",
          mutation(`/users/${user.id}/follow`, following ? "DELETE" : "POST"),
        ),
      );
    }
    const profile = await api("/users/" + user.id + "/profile");
    row.append(
      element(
        "p",
        `关注 ${profile.following} · 粉丝 ${profile.followers} · 已评分 ${profile.rated} 部`,
      ),
    );
    if (currentUser && currentUser.id !== user.id)
      row.append(element("p", `你们共同评分了 ${profile.common} 部电影`));
    if (profile.genres.length)
      row.append(element("p", "常给高分的类型 · " + profile.genres.join("、")));
    for (const [title, items] of [
      ["最近评分", profile.ratings],
      ["最近短评", profile.reviews],
      ["公开片单", profile.collections],
    ]) {
      if (!items.length) continue;
      row.append(element("h3", title));
      for (const item of items)
        row.append(
          element(
            "p",
            item.name
              ? collectionLink(item)
              : element(
                  "span",
                  link(item.title, "work/" + item.id),
                  " · " + (item.body ?? item.stars + " 星"),
                ),
          ),
        );
    }
    view.append(row);
  }
}

function recordSummary(record) {
  return [
    `状态：${statusNames[record.status] ?? "未标记"}`,
    record.rating && `当前评分 ${record.rating.stars} 星`,
    record.watch_logs.length && `观影 ${record.watch_logs.length} 次`,
    record.reviews.length && `${record.reviews.length} 条短评`,
  ]
    .filter(Boolean)
    .join(" · ");
}

async function insights(view) {
  if (!currentUser) return view.append(link("登录后查看统计", "account"));
  const [stats, suggestions] = await Promise.all([
    api("/me/statistics"),
    api("/me/recommendations"),
  ]);
  view.append(
    element("h2", "观影统计"),
    link("返回我的记录", "me"),
    element(
      "article",
      element(
        "h3",
        `看过 ${stats.films} 部 · 记录 ${stats.visits} 次 · 重看 ${stats.rewatches} 次`,
      ),
      element("p", "看过按电影去重，次数按日记统计，重看按手动标记统计。"),
      element(
        "p",
        `当前均分 ${stats.average ?? "暂无"} · ${stats.distribution.map((n, i) => `${i + 1} 星 ${n} 部`).join(" / ")}`,
      ),
    ),
  );
  if (stats.months.length) {
    const periods = (rows) =>
      rows.map((r) => r.period + " · " + r.visits + " 次").join("　");
    view.append(
      element("h3", "观影日历"),
      element("p", periods(stats.years)),
      element(
        "details",
        element("summary", "按月查看"),
        element("p", periods(stats.months)),
      ),
    );
  }
  if (stats.tags.length)
    view.append(
      element("h3", "常看类型"),
      element(
        "p",
        stats.tags.map((t) => t.name + " " + t.films + " 部").join(" · "),
      ),
    );
  for (const role of ["director", "actor"]) {
    const people = stats.people.filter((p) => p.role === role);
    if (people.length)
      view.append(
        element("h3", "常看的" + creditRoles[role]),
        element(
          "div",
          ...people.flatMap((p) => [
            link(p.name, `person/${p.id}`),
            `（${p.films} 部）　`,
          ]),
        ),
      );
  }
  view.append(
    element("h2", "为你推荐"),
    element(
      "p",
      "优先参考与你评分相近的用户给出的高分，再看你喜欢的导演、类型和站内评分。",
    ),
  );
  if (!suggestions.length)
    view.append(element("p", "暂无推荐，试试给喜欢的电影打分。"));
  for (const w of suggestions) {
    const reasons = [
      w.supporters && w.supporters + " 位口味相近的用户给了高分",
      w.directors.length && "同导演：" + w.directors.join("、"),
      w.tags.length && "相同类型：" + w.tags.join("、"),
      w.average_rating >= 4 &&
        `站内 ${w.average_rating} 星（${w.rating_count} 人）`,
    ].filter(Boolean);
    view.append(
      element(
        "article",
        link(w.title, `work/${w.id}`),
        element("p", reasons.join(" · ")),
      ),
    );
  }
}

async function me(view) {
  if (!currentUser) {
    view.append(link("登录后查看个人记录", "account"));
    return;
  }
  const [records, feed] = await Promise.all([api("/me"), api("/me/feed")]);
  view.append(
    element("h2", "我的记录"),
    link("观影统计与推荐", "insights"),
    element("h3", "观影记录"),
  );
  if (!records.work_records.length) view.append(element("p", "暂无观影记录"));
  for (const record of records.work_records) {
    view.append(
      element(
        "article",
        element("h4", link(record.title, `record/${record.work_id}`)),
        element("p", recordSummary(record)),
      ),
    );
  }
  view.append(element("h3", "关注动态"));
  if (!feed.length) view.append(element("p", "暂无动态"));
  for (const event of feed) {
    view.append(
      element(
        "p",
        link(event.title, `work/${event.work_id}`),
        " · ",
        link(event.nickname, "people/" + event.user_id),
        " · " + (event.body ?? `${event.stars} 星`),
      ),
    );
  }
  view.append(element("h3", "我的片单"));
  for (const collection of records.collections)
    view.append(element("p", collectionLink(collection)));
  if (!records.collections.length) view.append(element("p", "暂无片单"));
}

async function recordDetail(view, id) {
  if (!currentUser) {
    view.append(link("登录后查看个人记录", "account"));
    return;
  }
  if (!id) {
    view.append(link("返回我的记录", "me"));
    return;
  }
  const { work_records: records } = await api("/me");
  const record = records.find((item) => item.work_id === Number(id));
  view.append(link("返回我的记录", "me"));
  if (!record) {
    view.append(
      element("p", "暂无这部电影的个人记录"),
      link("前往作品详情", `work/${id}`),
    );
    return;
  }

  view.append(
    element("h2", record.title),
    link("查看作品详情", `work/${id}`),
    element("p", recordSummary(record)),
    statusControls(id, record.status, true),
  );
  if (record.rating && !record.rating.watch_log_id) {
    const { stars } = record.rating;
    const path = `/works/${id}/rating`;
    view.append(
      element(
        "article",
        element("h3", "当前评分"),
        form(
          "修改评分",
          [
            [
              "星级",
              select(
                "stars",
                [1, 2, 3, 4, 5].map((value) => [value, `${value} 星`]),
                stars,
              ),
            ],
          ],
          (data) => mutation(path, "PATCH", { stars: Number(data.stars) })(),
        ),
        button("删除评分", mutation(path, "DELETE")),
      ),
    );
  }

  view.append(element("h3", "观影日记"));
  for (const entry of record.watch_logs) {
    const path = `/watch-logs/${entry.id}`;
    const details = [
      entry.watched_on,
      entry.is_rewatch && "重看",
      entry.stars && `${entry.stars} 星`,
      record.rating?.watch_log_id === entry.id && "当前评分",
    ]
      .filter(Boolean)
      .join(" · ");
    view.append(
      element(
        "article",
        element("h4", details),
        watchForm("保存修改", "PATCH", path, entry),
        button("删除这次观影", mutation(path, "DELETE")),
      ),
    );
  }
  view.append(
    element(
      "details",
      element("summary", "记录一次观影"),
      watchForm("保存观影记录", "POST", `/works/${id}/watch-logs`),
    ),
  );

  const separateReviews = record.reviews.filter(
    (review) => !review.watch_log_id,
  );
  if (separateReviews.length) view.append(element("h3", "其他短评"));
  for (const review of separateReviews) {
    view.append(
      element("article", element("p", review.body), ...reviewEditor(review)),
    );
  }
}

const views = {
  works,
  work: workDetail,
  collections,
  collection: collectionDetail,
  people,
  person: personDetail,
  me,
  insights,
  record: recordDetail,
  account: accountView,
  ranking: async (view) => {
    const ranked = await api("/ranking");
    view.append(
      element("h2", "高分榜"),
      ...(ranked.length
        ? ranked.map(workCard)
        : [element("p", "暂无站内评分")]),
    );
  },
};

async function render() {
  const panel = element("div");
  root.replaceChildren(panel);
  try {
    const session = await api("/auth/session");
    if (!panel.isConnected) return;
    currentUser = session;
    account.textContent = session?.nickname ?? "登录 / 注册";
    const [route, query] = (location.hash.slice(1) || "works").split("?", 2);
    const [name, id] = route.split("/");
    if (!Object.hasOwn(views, name) || (id && !/^\d+$/.test(id))) {
      panel.append(element("p", "页面不存在"));
      return;
    }
    await views[name](panel, id, new URLSearchParams(query));
  } catch (error) {
    if (panel.isConnected) panel.append(element("p", error.message));
  }
}

window.addEventListener("hashchange", () => {
  notice.textContent = "";
  void render();
});
void render();
