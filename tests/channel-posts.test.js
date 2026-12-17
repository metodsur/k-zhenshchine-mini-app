const test = require('node:test');
const assert = require('node:assert/strict');
const { setupEnv, createWorld, call } = require('./helpers/fake-world');

setupEnv({ QSTASH_TOKEN: 'q', TELEGRAM_REMINDER_SECRET: 'rs' });
const posts = require('../lib/channel-posts');
const collections = require('../lib/os-collections');
const webhook = require('../api/telegram/webhook');
const reminder = require('../api/telegram/reminder');

// Moscow time → timestamp.
const msk = (date, time) => Date.parse(`${date}T${time}:00+03:00`);
const toChannel = (world) => world.sent('sendMessage').filter((m) => m.chat_id === '@test_channel');

test('pause blocks free-channel QStash posts, catch-up, and VK mirror while unrelated delayed ping still works', async () => {
  const oldPause = process.env.TEXT_PUBLICATIONS_PAUSED;
  const oldVkGroup = process.env.VK_GROUP_ID;
  const oldVkToken = process.env.VK_GROUP_TOKEN;
  process.env.TEXT_PUBLICATIONS_PAUSED = 'true';
  process.env.VK_GROUP_ID = '12345';
  process.env.VK_GROUP_TOKEN = 'test-vk-token';
  try {
    const world = createWorld();
    const date = '2026-12-17';
    assert.deepEqual(await posts.schedule(msk(date, '09:00')), []);
    assert.deepEqual(await posts.publish(date, '10:00', msk(date, '18:00')), { skipped: 'paused' });
    assert.deepEqual(await posts.catchUp(msk(date, '18:00')), { skipped: 'paused' });
    const queued = await call(reminder, { method: 'POST', headers: { 'x-reminder-secret': 'rs' }, body: { kind: 'channel_post', date, slot: '10:00' } });
    assert.equal(queued.status, 200);
    assert.deepEqual(queued.body.result, { skipped: 'paused' });
    const ping = await call(reminder, { method: 'POST', headers: { 'x-reminder-secret': 'rs' }, body: { kind: 'ping', chatId: 900 } });
    assert.equal(ping.status, 200);
    assert.equal(world.qstash.length, 0);
    assert.equal(toChannel(world).length, 0);
    assert.equal(world.vk.length, 0);
    assert.equal(world.sent('sendMessage').filter((m) => m.chat_id === 900).length, 1);
  } finally {
    process.env.TEXT_PUBLICATIONS_PAUSED = oldPause;
    if (oldVkGroup === undefined) delete process.env.VK_GROUP_ID; else process.env.VK_GROUP_ID = oldVkGroup;
    if (oldVkToken === undefined) delete process.env.VK_GROUP_TOKEN; else process.env.VK_GROUP_TOKEN = oldVkToken;
  }
});

test('launch day: three posts at their time, the first one pinned, the counter filled in, each once', async () => {
  const world = createWorld();
  world.memberCounts['@test_channel'] = 37;
  assert.deepEqual(await posts.publish('2026-10-27', '10:00', msk('2026-10-26', '10:00')), { skipped: 'not_today' });
  assert.deepEqual(await posts.publish('2026-10-27', '13:00', msk('2026-10-27', '10:00')), { skipped: 'early' });
  assert.deepEqual(await posts.publish('2026-10-27', '10:00', msk('2026-10-27', '10:00')), { sent: 'ritual' });
  assert.deepEqual(await posts.publish('2026-10-27', '10:00', msk('2026-10-27', '10:01')), { skipped: 'already_sent' });
  const [ritual] = toChannel(world);
  assert.match(ritual.text, /^📌 Начни отсюда/);
  // No inline buttons (they hide the comments): the button is a link at the end of the text.
  assert.equal(ritual.reply_markup, undefined);
  assert.equal(ritual.parse_mode, 'HTML');
  assert.match(ritual.text, /Ты уже достаточна, чтобы быть здесь\.\n\n👉 <a href="https:\/\/t\.me\/K_zhenshcine_bot\?start=go_ritual">Пройти ритуал видимости ✨<\/a>$/);
  assert.equal(world.sent('pinChatMessage').length, 1);
  assert.equal(world.sent('pinChatMessage')[0].chat_id, '@test_channel');
  assert.equal(typeof world.sent('pinChatMessage')[0].message_id, 'number');

  // The evening run sends what QStash did not deliver.
  const late = await posts.catchUp(msk('2026-10-27', '18:00'));
  assert.deepEqual(late['13:00'], { sent: 'rubrics' });
  assert.deepEqual(late['17:00'], { sent: 'explore' });
  const rubrics = toChannel(world)[1];
  assert.match(rubrics.text, /сейчас нас 37 🤍/);
  assert.equal(rubrics.reply_markup, undefined);
  assert.doesNotMatch(rubrics.text, /<a /);
  assert.equal(toChannel(world).length, 3);
});

test('morning schedules today\'s posts for 10:00 / 13:00 / 17:00 Moscow; nothing before the launch', async () => {
  const world = createWorld();
  assert.deepEqual(await posts.schedule(msk('2026-10-26', '09:00')), []);
  const r = await posts.schedule(msk('2026-10-27', '09:00'));
  assert.deepEqual(r.map((x) => x.in_s), [3600, 4 * 3600, 8 * 3600]);
  assert.deepEqual(world.qstash.map((q) => q.body.slot), ['10:00', '13:00', '17:00']);
  assert.equal(world.qstash[0].body.kind, 'channel_post');
});

test('weekly grid: rotating video, Saturday announcement, updated Monday and Sunday copy, affirmations never repeat', async () => {
  createWorld();
  const wed1 = await posts.build('2026-10-28', '10:00');
  const wed2 = await posts.build('2026-11-04', '10:00');
  assert.match(wed1.text, /первое видео .*«Как притягивать нужные ресурсы в любом объёме»/);
  assert.match(wed2.text, /второе видео .*«Нюансы создания желаемой реальности»/);
  const monday = await posts.build('2026-11-02', '10:00');
  assert.match(monday.text, /^Новая неделя — мягкий шаг к себе ☀️🤍/);
  assert.match(monday.text, /от дефицита — к целостности и наполненности, от наполненности — к изобилию/);
  assert.match(monday.text, /«Женщина женщине — дом» 🏡🤍/);
  assert.match(monday.text, /чего я сейчас действительно хочу/);
  const revisedSunday = await posts.build('2026-11-08', '10:00');
  assert.match(revisedSunday.text, /На этой неделе мы говорили о собственном пути, передаче знаний, ресурсах, целостности, Дне дружбы и многомерности 🤍/);
  assert.doesNotMatch(revisedSunday.text, /За эту неделю у нас были/);
  assert.match((await posts.build('2026-10-31', '10:00')).text, /Сегодня Варвара делится сакральными знаниями и практиками многомерности/);
  const sunday = await posts.build('2026-11-01', '13:00');
  assert.match(sunday.text, /^Хочешь выйти в эфир/);
  assert.match(sunday.text, /Со следующей недели каждый вторник/);
  assert.deepEqual([...sunday.html.matchAll(/go_(\w+)"/g)].map((m) => m[1]), ['about', 'expert']);
  assert.match((await posts.build('2026-11-08', '13:00')).text, /\n\nКаждый вторник — День эфиров/);
  for (const monday of ['2026-11-02', '2026-11-09', '2026-11-16']) {
    const lines = [];
    for (let d = 0; d < 7; d++) {
      const date = new Date(Date.parse(`${monday}T12:00:00Z`) + d * 864e5).toISOString().slice(0, 10);
      for (const p of posts.plan(date)) lines.push(posts.AFFIRMATIONS[p.aff]);
    }
    assert.equal(lines.length, 9);
    assert.equal(new Set(lines).size, 9);
  }
});

test('Tuesday uses the approved fallback without experts and lists only assigned experts when present', async () => {
  const world = createWorld();
  const fallback = await posts.build('2026-11-03', '10:00');
  assert.equal(fallback.post, 'broadcasts_empty');
  assert.match(fallback.text, /расписание эфиров на эту неделю пока не сформировано/);
  assert.match(fallback.text, /Передача рождается из наполненности/);
  assert.match(fallback.html, /start=go_expert/);
  assert.deepEqual(await posts.publish('2026-11-03', '10:00', msk('2026-11-03', '10:00')), { sent: 'broadcasts_empty' });
  assert.equal(toChannel(world).length, 1);
  assert.equal(world.sent('sendMessage').some((m) => m.chat_id === '900' && /нет ни одного назначенного слота/.test(m.text)), false);
  await collections.saveItem('experts', { title: 'Энергия женщины', name: 'Анна', stage: 'slot', air_date: '2026-11-10', air_time: '16:30' }, 't');
  await collections.saveItem('experts', { title: 'Опора', name: 'Мария', stage: 'slot', air_date: '2026-11-10', air_time: '16:00' }, 't');
  await collections.saveItem('experts', { title: 'Не сейчас', name: 'Ольга', stage: 'new', air_date: '2026-11-10', air_time: '17:00' }, 't');
  const tue = await posts.build('2026-11-10', '10:00');
  assert.match(tue.text, /Подтверждённое расписание на сегодня 🕐\n16:00 — Мария, «Опора»\n16:30 — Анна, «Энергия женщины»\n/);
  assert.match(tue.text, /Вторник — день живого голоса/);
  assert.doesNotMatch(tue.text, /5 эфиров по 30 минут|с 16:00 до 18:30/);
  assert.doesNotMatch(tue.text, /Ольга/);
});

test('Nov 10–15 date-specific copy is scheduled for the approved eight slots and the usual grid resumes afterward', async () => {
  createWorld();
  assert.deepEqual(posts.plan('2026-11-10').map((p) => p.slot), ['10:00']);
  assert.deepEqual(posts.plan('2026-11-11').map((p) => p.slot), ['10:00']);
  assert.deepEqual(posts.plan('2026-11-12').map((p) => p.slot), ['10:00']);
  assert.deepEqual(posts.plan('2026-11-13').map((p) => p.slot), ['10:00', '13:00']);
  assert.deepEqual(posts.plan('2026-11-14').map((p) => p.slot), ['10:00']);
  assert.deepEqual(posts.plan('2026-11-15').map((p) => p.slot), ['10:00', '13:00']);

  const tuesday = await posts.build('2026-11-10', '10:00');
  assert.equal(tuesday.post, 'broadcasts_empty_nov10');
  assert.match(tuesday.text, /На сегодня подтверждённых эфиров пока нет/);
  assert.match(tuesday.html, /start=go_expert/);

  const wednesday = await posts.build('2026-11-11', '10:00');
  assert.match(wednesday.text, /третье видео серии «Изобильная реальность» — «Как получать подарки от пространства»/);
  assert.match(wednesday.text, /Ритуал дня:/);

  const thursday = await posts.build('2026-11-12', '10:00');
  assert.match(thursday.text, /добро пожаловать к нам/);
  assert.match(thursday.text, /Ритуал дня — 15 минут для себя/);

  const fridayWelcome = await posts.build('2026-11-13', '10:00');
  assert.match(fridayWelcome.text, /добро пожаловать/);
  assert.match(fridayWelcome.text, /один из важных ритуалов экосистемы/);
  assert.match(fridayWelcome.text, /близкую по духу/);
  assert.match(fridayWelcome.text, /можешь быть полезна другой женщине/);
  assert.match(fridayWelcome.text, /без чувства долга/);

  const speaker = await posts.build('2026-11-13', '13:00');
  assert.match(speaker.text, /путь к эфиру/);
  assert.match(speaker.text, /Пригласи 20 женщин/);
  assert.match(speaker.text, /не автоматическое назначение на эфир/);
  assert.deepEqual([...speaker.html.matchAll(/go_(\w+)"/g)].map((m) => m[1]), ['about', 'expert']);

  const saturday = await posts.build('2026-11-14', '10:00');
  assert.match(saturday.text, /Ритуал дня:/);
  const sunday = await posts.build('2026-11-15', '10:00');
  assert.match(sunday.text, /Недельный ритуал внедрения/);
  assert.match(sunday.text, /желаниях, голосах и знаниях, ресурсах, целостности, принятии и многомерности/);
  const sundayInvite = await posts.build('2026-11-15', '13:00');
  assert.match(sundayInvite.text, /без обязанности и спешки/);
  assert.match(sundayInvite.text, /слот команда согласует отдельно/);

  assert.equal(posts.plan('2026-11-16')[0].post, 'monday');
  assert.equal(posts.plan('2026-11-20')[0].post, 'accept_nov20');
  assert.equal(posts.plan('2026-11-20')[1].post, 'friendship_nov20');
});

test('Nov 17–22 approved copy uses the regular slots and gates the expert form behind 20 real joins', async () => {
  createWorld();
  const slots = {
    '2026-11-17': ['10:00'], '2026-11-18': ['10:00'], '2026-11-19': ['10:00'],
    '2026-11-20': ['10:00', '13:00'], '2026-11-21': ['10:00'], '2026-11-22': ['10:00', '13:00']
  };
  for (const [date, expected] of Object.entries(slots)) assert.deepEqual(posts.plan(date).map((p) => p.slot), expected);

  const fallback = await posts.build('2026-11-17', '10:00');
  assert.equal(fallback.post, 'broadcasts_empty_nov17');
  assert.match(fallback.text, /Пока мы почти не видим активности/);
  assert.match(fallback.text, /20 женщин присоединиться к пространству/);
  assert.match(fallback.text, /Считаются те, кто действительно пришёл по твоей ссылке/);
  assert.match(fallback.text, /Когда присоединится 20-я участница, бот пришлёт тебе доступ к анкете/);
  assert.deepEqual([...fallback.html.matchAll(/go_(\w+)"/g)].map((m) => m[1]), ['about']);

  await collections.saveItem('experts', { title: 'Опора', name: 'Мария', stage: 'slot', air_date: '2026-11-17', air_time: '16:00' }, 't');
  const scheduled = await posts.build('2026-11-17', '10:00');
  assert.equal(scheduled.post, 'broadcasts_nov17');
  assert.match(scheduled.text, /16:00 — Мария, «Опора»/);

  const wed = await posts.build('2026-11-18', '10:00');
  assert.match(wed.text, /четвёртое видео серии/);
  const fri = await posts.build('2026-11-20', '13:00');
  assert.match(fri.text, /важный ритуал экосистемы/i);
  assert.match(fri.text, /женщину, близкую по духу/);
  assert.match(fri.text, /чем ты сама можешь быть полезна другой женщине/);

  const expertPath = await posts.build('2026-11-22', '13:00');
  assert.match(expertPath.text, /Пригласи 20 женщин присоединиться/);
  assert.match(expertPath.text, /Считаются те, кто действительно пришёл по твоей ссылке/);
  assert.match(expertPath.text, /бот пришлёт тебе доступ к анкете эксперта/);
  assert.deepEqual([...expertPath.html.matchAll(/go_(\w+)"/g)].map((m) => m[1]), ['about']);
  assert.equal(posts.plan('2026-11-23')[0].post, 'monday');
});

test('a post button opens the right page of the app through the bot', async () => {
  const world = createWorld();
  world.members.add('7001');
  const res = await call(webhook, { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'test-webhook-secret' },
    body: { message: { chat: { id: 7001, type: 'private' }, from: { id: 7001, first_name: 'Анна' }, text: '/start go_abundance' } } });
  assert.equal(res.status, 200);
  const reply = world.sent('sendMessage').find((m) => m.chat_id === 7001);
  assert.equal(reply.reply_markup.inline_keyboard[0][0].web_app.url, 'https://app.example.test/abundance.html');
});

test('VK: each post is repeated on the community wall with links instead of buttons; off without the key', async () => {
  const world = createWorld();
  assert.deepEqual(await posts.publish('2026-10-27', '10:00', msk('2026-10-27', '10:00')), { sent: 'ritual' });
  assert.equal(world.vk.length, 0);

  process.env.VK_GROUP_ID = 'club12345';
  process.env.VK_GROUP_TOKEN = 'vk-token';
  try {
    assert.deepEqual(await posts.publish('2026-10-27', '13:00', msk('2026-10-27', '13:00')), { sent: 'rubrics', vk: 'sent' });
    assert.deepEqual(await posts.publish('2026-10-27', '13:00', msk('2026-10-27', '13:05')), { skipped: 'already_sent', vk: 'already_sent' });
    // The morning post went out before VK was on: the evening run adds it to VK only.
    const late = await posts.catchUp(msk('2026-10-27', '18:00'));
    assert.deepEqual(late['10:00'], { skipped: 'already_sent', vk: 'sent' });
    assert.deepEqual(late['17:00'], { sent: 'explore', vk: 'sent' });
    assert.equal(toChannel(world).length, 3);
    assert.equal(world.vk.length, 3);
    const ritual = world.vk[1].params;
    assert.equal(world.vk[1].method, 'wall.post');
    assert.equal(ritual.owner_id, '-12345');
    assert.equal(ritual.from_group, '1');
    assert.equal(ritual.access_token, 'vk-token');
    assert.match(ritual.message, /^📌 Начни отсюда/);
    assert.match(ritual.message, /Ты уже достаточна, чтобы быть здесь\.\n\nПройти ритуал видимости ✨\nhttps:\/\/t\.me\/K_zhenshcine_bot\?start=vk_ritual$/);

    // A VK error never stops Telegram; the team hears once a day, the evening run tries again.
    world.vkError = 'Access denied';
    assert.deepEqual(await posts.publish('2026-10-28', '10:00', msk('2026-10-28', '10:00')), { sent: 'resources', vk: 'error' });
    assert.deepEqual((await posts.catchUp(msk('2026-10-28', '18:00')))['10:00'], { skipped: 'already_sent', vk: 'error' });
    const alerts = world.sent('sendMessage').filter((m) => /не вышел во ВКонтакте/.test(m.text));
    assert.ok(alerts.length >= 1);
    assert.equal(new Set(alerts.map((m) => m.chat_id)).size, alerts.length);
    world.vkError = null;
    assert.deepEqual((await posts.catchUp(msk('2026-10-28', '18:30')))['10:00'], { skipped: 'already_sent', vk: 'sent' });
  } finally {
    delete process.env.VK_GROUP_ID;
    delete process.env.VK_GROUP_TOKEN;
  }
});

test('a link under a VK post opens the page and counts the woman as coming from VK', async () => {
  const world = createWorld();
  world.members.add('7002');
  const res = await call(webhook, { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'test-webhook-secret' },
    body: { message: { chat: { id: 7002, type: 'private' }, from: { id: 7002, first_name: 'Вера' }, text: '/start vk_accept' } } });
  assert.equal(res.status, 200);
  const reply = world.sent('sendMessage').find((m) => m.chat_id === 7002);
  assert.equal(reply.reply_markup.inline_keyboard[0][0].web_app.url, 'https://app.example.test/accept.html');
  assert.equal((await require('../lib/crm').getCard('tg7002')).source, 'ВКонтакте');
});

test('the ritual button opens the ritual itself, even for those who passed it; with the main Mini App buttons open the app at once', async () => {
  const world = createWorld();
  world.members.add('7002');
  await call(webhook, { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'test-webhook-secret' },
    body: { message: { chat: { id: 7002, type: 'private' }, from: { id: 7002, first_name: 'Оля' }, text: '/start go_ritual' } } });
  assert.equal(world.sent('sendMessage').find((m) => m.chat_id === 7002).reply_markup.inline_keyboard[0][0].web_app.url, 'https://app.example.test/rituals.html?open=1');

  world.mainWebApp = true;
  posts.resetDirect();
  const ritual = await posts.build('2026-10-27', '10:00');
  assert.match(ritual.html, /href="https:\/\/t\.me\/K_zhenshcine_bot\?startapp=ritual"/);
  assert.match(posts.vkText(ritual), /\?start=vk_ritual/);

  world.pinned = { message_id: 55, text: '📌 Начни отсюда 🤍 …' };
  assert.deepEqual(await posts.refreshPinned(), { ok: true, direct: true });
  const edit = world.sent('editMessageReplyMarkup')[0];
  assert.equal(edit.message_id, 55);
  assert.equal(edit.reply_markup.inline_keyboard[0][0].url, 'https://t.me/K_zhenshcine_bot?startapp=ritual');
  world.pinned = { message_id: 56, text: 'Другой пост' };
  assert.deepEqual(await posts.refreshPinned(), { ok: false, reason: 'not_ritual_post' });
  posts.resetDirect();
});

test('/fixbutton: the owner points the button of a channel post to any link', async () => {
  const world = createWorld();
  const send = (id, text) => call(webhook, { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'test-webhook-secret' },
    body: { message: { chat: { id, type: 'private' }, from: { id, first_name: 'В' }, text } } });
  await send(900, '/fixbutton https://t.me/k_zhenshcine/7 https://t.me/k_zhenshcine/9');
  const edit = world.sent('editMessageReplyMarkup')[0];
  assert.equal(edit.message_id, 7);
  assert.deepEqual(edit.reply_markup.inline_keyboard, [[{ text: 'Пройти ритуал видимости ✨', url: 'https://t.me/k_zhenshcine/9' }]]);
  assert.match(world.sent('sendMessage').at(-1).text, /Готово/);
  await send(7002, '/fixbutton https://t.me/k_zhenshcine/7 https://evil.example');
  assert.equal(world.sent('editMessageReplyMarkup').length, 1);
});

test('/fixpost: a post that went out with buttons gets the links in its text, so the comments come back', async () => {
  const world = createWorld();
  world.mainWebApp = true;
  posts.resetDirect();
  const send = (id, text) => call(webhook, { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'test-webhook-secret' },
    body: { message: { chat: { id, type: 'private' }, from: { id, first_name: 'В' }, text } } });
  await send(900, '/fixpost https://t.me/k_zhenshcine/12 10:00 2026-10-28');
  const edit = world.sent('editMessageText')[0];
  assert.equal(edit.message_id, 12);
  assert.equal(edit.parse_mode, 'HTML');
  assert.equal(edit.reply_markup, undefined);
  assert.match(edit.text, /^Среда — день ресурсов/);
  assert.match(edit.text, /startapp=abundance/);
  assert.match(world.sent('sendMessage').at(-1).text, /Готово/);
  await send(7002, '/fixpost https://t.me/k_zhenshcine/12 10:00');
  assert.equal(world.sent('editMessageText').length, 1);
  posts.resetDirect();
});

test('a failed check of the main Mini App is not remembered and keeps the links opening the app', async () => {
  const world = createWorld();
  posts.resetDirect();
  world.failGetMe = true;
  assert.equal(await posts.directOpen(), true);
  world.failGetMe = false;
  assert.equal(await posts.directOpen(), false);
  posts.resetDirect();
});
