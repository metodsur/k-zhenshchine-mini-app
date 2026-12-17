const test = require('node:test');
const assert = require('node:assert/strict');
const { setupEnv, createWorld, call } = require('./helpers/fake-world');

setupEnv({ TELEGRAM_CLUB_CHAT_ID: '-1004375885816', TELEGRAM_REMINDER_SECRET: 'rem-secret', QSTASH_TOKEN: 'q' });
const posts = require('../lib/club-posts');
const webhook = require('../api/telegram/webhook');
const reminder = require('../api/telegram/reminder');

const CLUB = { id: -1004375885816, type: 'supergroup' };
const at = (date, time) => Date.parse(`${date}T${time}:00+03:00`);
const toClub = (world) => world.sent('sendMessage').filter((m) => String(m.chat_id) === '-1004375885816');

test('pause blocks club QStash posts, catch-up, new slots, and the welcome pin', async () => {
  const oldPause = process.env.TEXT_PUBLICATIONS_PAUSED;
  process.env.TEXT_PUBLICATIONS_PAUSED = 'true';
  try {
    const world = createWorld();
    const date = '2026-12-17';
    assert.deepEqual(await posts.schedule(at(date, '09:00')), []);
    assert.deepEqual(await posts.publish(date, '10:00', at(date, '18:00')), { skipped: 'paused' });
    assert.deepEqual(await posts.catchUp(at(date, '18:00')), { skipped: 'paused' });
    const queued = await call(reminder, { method: 'POST', headers: { 'x-reminder-secret': 'rem-secret' }, body: { kind: 'club_post', date, slot: '10:00' } });
    assert.equal(queued.status, 200);
    assert.deepEqual(queued.body.result, { skipped: 'paused' });
    assert.equal(world.qstash.length, 0);
    assert.equal(toClub(world).length, 0);
    assert.equal(world.sent('pinChatMessage').length, 0);
  } finally {
    process.env.TEXT_PUBLICATIONS_PAUSED = oldPause;
  }
});

test('the plan: ritual at 10:00 and «Волшебство дня» at 20:00; networking every 2nd Thursday from 05.11', async () => {
  createWorld();
  assert.deepEqual(await posts.plan('2026-11-01'), [], 'nothing before the club grid starts');
  assert.deepEqual((await posts.plan('2026-11-02')).map((p) => p.post), ['ritual', 'magic']);
  assert.deepEqual((await posts.plan('2026-11-04')).map((p) => `${p.slot} ${p.post}`), ['10:00 ritual', '17:00 announce', '20:00 magic']);
  assert.deepEqual((await posts.plan('2026-11-05')).map((p) => `${p.slot} ${p.post}`), ['10:00 report', '10:05 experts', '11:50 call_soon', '20:00 magic']);
  assert.deepEqual((await posts.plan('2026-11-12')).map((p) => p.post), ['ritual', 'magic'], 'the week between networkings');
  assert.equal((await posts.plan('2026-11-19'))[0].post, 'report');
});

test('every week of a 4-week round has its own text; then it repeats', async () => {
  createWorld();
  const monday = async (date) => (await posts.build(date, '10:00')).texts[0].split('\n\n🤍')[0].slice(0, 60);
  const weeks = await Promise.all(['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30'].map(monday));
  assert.equal(new Set(weeks.slice(0, 4)).size, 4);
  assert.equal(weeks[4], weeks[0]);
  const wed = (await posts.build('2026-11-11', '10:00')).texts[0];
  assert.match(wed, /День коллабораций/);
  assert.match(wed, /«Мои ресурсы»/);
  assert.match(wed, /10 подруг/);
});

test('Nov 9–15 approved club copy is date-scoped to remaining slots and weekly rotation resumes Nov 16', async () => {
  const world = createWorld();
  const expectedSlots = {
    '2026-11-09': ['10:00', '20:00'],
    '2026-11-10': ['10:00', '20:00'],
    '2026-11-11': ['10:00', '20:00'],
    '2026-11-12': ['10:00', '20:00'],
    '2026-11-13': ['10:00', '20:00'],
    '2026-11-14': ['10:00', '20:00'],
    '2026-11-15': ['10:00', '20:00']
  };
  for (const [date, slots] of Object.entries(expectedSlots)) {
    assert.deepEqual((await posts.plan(date)).map((p) => p.slot), slots);
  }

  // The Nov 9 morning post is not replaced; only the approved future evening slot is in scope.
  const mondayMorning = await posts.build('2026-11-09', '10:00', at('2026-11-09', '10:00'));
  assert.match(mondayMorning.texts[0], /день твоего ДА/);
  const mondayEvening = await posts.build('2026-11-09', '20:00', at('2026-11-09', '20:00'));
  assert.match(mondayEvening.texts[0], /Как сегодня прожилось твоё ДА/);

  const tuesday = await posts.build('2026-11-10', '10:00', at('2026-11-10', '10:00'));
  assert.match(tuesday.texts[0], /Вторник — день принятия/);
  assert.match(tuesday.texts[0], /Принять — не значит задолжать/);
  assert.match(tuesday.texts[0], /Расписание экспертных встреч на эту неделю пока не подтверждено/);
  assert.match(tuesday.texts[0], /\n\n.+$/);
  const tuesdayMagic = await posts.build('2026-11-10', '20:00', at('2026-11-10', '20:00'));
  assert.match(tuesdayMagic.texts[0], /Что сегодня ты смогла принять/);

  world.kv.set('stats:club:collabs:total', '7');
  const wednesday = await posts.build('2026-11-11', '10:00', at('2026-11-11', '10:00'));
  assert.match(wednesday.texts[0], /День коллабораций/);
  assert.match(wednesday.texts[0], /В клубе уже 7 коллабораций/);
  assert.match(wednesday.texts[0], /ясность, время и границы обеих сторон/);
  assert.equal(wednesday.reply_markup.inline_keyboard.length, 2);
  assert.match((await posts.build('2026-11-11', '20:00', at('2026-11-11', '20:00'))).texts[0], /С кем ты сегодня познакомилась/);

  const thursdayPlan = await posts.plan('2026-11-12');
  assert.deepEqual(thursdayPlan.map((p) => p.post), ['ritual', 'magic']);
  const thursday = await posts.build('2026-11-12', '10:00', at('2026-11-12', '10:00'));
  assert.match(thursday.texts[0], /день твоих граней/);
  assert.match(thursday.texts[0], /На этой неделе большого онлайн-нетворкинга нет/);
  assert.match((await posts.build('2026-11-12', '20:00', at('2026-11-12', '20:00'))).texts[0], /Какую свою грань ты сегодня заметила/);

  const friday = await posts.build('2026-11-13', '10:00', at('2026-11-13', '10:00'));
  assert.match(friday.texts[0], /Пятница — день признания/);
  assert.match(friday.texts[0], /не нужно делиться личным в общем чате/);
  assert.match(friday.texts[0], /«Зеркало» — личная практика с Мастером/);
  assert.equal(friday.reply_markup.inline_keyboard[0][0].text, 'Записаться на «Зеркало» 🪞');
  assert.match((await posts.build('2026-11-13', '20:00', at('2026-11-13', '20:00'))).texts[0], /Кто сегодня увидел тебя/);

  const saturday = await posts.build('2026-11-14', '10:00', at('2026-11-14', '10:00'));
  assert.match(saturday.texts[0], /День наполнения себя/);
  assert.match(saturday.texts[0], /сакральной практикой из места силы/);
  assert.match((await posts.build('2026-11-14', '20:00', at('2026-11-14', '20:00'))).texts[0], /Что сегодня тебя наполнило/);

  world.kv.set('stats:club:magic:2026-11-15', '5');
  const sunday = await posts.build('2026-11-15', '10:00', at('2026-11-15', '10:00'));
  assert.match(sunday.texts[0], /ритуал — не экзамен по продуктивности/);
  assert.match(sunday.texts[0], /10 подруг — две недели клуба/);
  assert.match(sunday.texts[0], /20 — возможность подать заявку на эфир/);
  assert.doesNotMatch(sunday.texts[0], /20 — твой эфир/);
  assert.match(sunday.texts[0], /Ты уже достаточна, чтобы быть здесь/);
  assert.match((await posts.build('2026-11-15', '20:00', at('2026-11-15', '20:00'))).texts[0], /было 5 историй волшебства/);

  const nextMonday = await posts.build('2026-11-16', '10:00', at('2026-11-16', '10:00'));
  assert.match(nextMonday.texts[0], /Новая неделя — и новое пространство для себя/);
  assert.match((await posts.build('2026-11-16', '20:00', at('2026-11-16', '20:00'))).texts[0], /Какое маленькое «да» ты сегодня сказала себе/);
});

test('posts go to the club group once and never early; the welcome is pinned once', async () => {
  const world = createWorld();
  assert.deepEqual(await posts.publish('2026-11-02', '10:00', at('2026-11-02', '09:59')), { skipped: 'early' });
  assert.equal((await posts.publish('2026-11-02', '10:00', at('2026-11-02', '10:00'))).sent, 'ritual');
  assert.deepEqual(await posts.publish('2026-11-02', '10:00', at('2026-11-02', '10:01')), { skipped: 'already_sent' });
  assert.match(toClub(world)[0].text, /Я говорю ДА/);

  await posts.schedule(at('2026-11-02', '09:00'));
  await posts.schedule(at('2026-11-03', '09:00'));
  assert.equal(toClub(world).filter((m) => /Добро пожаловать в клуб «Наполнение»/.test(m.text)).length, 1);
  assert.equal(world.sent('pinChatMessage').length, 1);
  assert.deepEqual(world.qstash.filter((q) => q.body.kind === 'club_post').map((q) => q.body.slot), ['10:00', '20:00', '10:00', '20:00']);
});

test('networking day: the two-week results count collaborations, new members and new experts', async () => {
  const world = createWorld();
  const now = at('2026-11-05', '10:00');
  world.kv.set('stats:club:collabs:2026-11-04', '2');
  world.kv.set('stats:club:collabs:2026-10-20', '5');
  await posts.onJoin({ id: 11, first_name: 'Аня' }, now - 3 * 864e5);
  await posts.onJoin({ id: 12, first_name: 'Оля' }, now - 864e5);
  await posts.onJoin({ id: 11, first_name: 'Аня' }, now - 864e5);
  world.kv.set('os:col:experts', JSON.stringify([
    { id: 'a', name: 'Мария', title: 'Деньги и женственность', invited: 23, levels_url: 'https://yrovni.ru/u/1', stage: 'slot', updated_at: new Date(now - 864e5).toISOString() },
    { id: 'b', name: 'Старая', title: 'x', stage: 'done', updated_at: new Date(now - 30 * 864e5).toISOString() },
    { id: 'c', name: 'Новая анкета', title: 'y', stage: 'new', updated_at: new Date(now).toISOString() }
  ]));
  await posts.publish('2026-11-05', '10:00', now);
  await posts.publish('2026-11-05', '10:05', now + 5 * 60e3);
  const sent = toClub(world).map((m) => m.text);
  const welcomes = sent.filter((t) => /добро пожаловать в клуб/.test(t));
  assert.equal(welcomes.length, 2, 'each new member is welcomed once');
  const report = sent.find((t) => t.startsWith('Итоги двух недель'));
  assert.match(report, /Коллабораций: 2\n/);
  assert.match(report, /Новых участниц клуба: 2\n/);
  assert.match(report, /Новых экспертов пространства: 1\n/);
  assert.match(report, /ссылка придёт перед стартом/);
  const expert = sent.find((t) => t.startsWith('Знакомьтесь: Мария'));
  assert.match(expert, /23 женщин/);
  assert.match(expert, /yrovni\.ru\/u\/1/);
});

test('Nov 16–22 copy is date-scoped; Nov 19 networking keeps dynamic schedule, URL and report metrics', async () => {
  const world = createWorld();
  const expected = {
    '2026-11-16': ['10:00', '20:00'],
    '2026-11-17': ['10:00', '20:00'],
    '2026-11-18': ['10:00', '17:00', '20:00'],
    '2026-11-19': ['10:00', '10:05', '11:50', '20:00'],
    '2026-11-20': ['10:00', '20:00'],
    '2026-11-21': ['10:00', '20:00'],
    '2026-11-22': ['10:00', '20:00']
  };
  for (const [date, slots] of Object.entries(expected)) assert.deepEqual((await posts.plan(date)).map((p) => p.slot), slots);

  const monday = await posts.build('2026-11-16', '10:00', at('2026-11-16', '10:00'));
  assert.match(monday.texts[0], /Новая неделя — и новое пространство для себя/);
  assert.match((await posts.build('2026-11-17', '10:00', at('2026-11-17', '10:00'))).texts[0], /Вторник — день принятия/);
  const wed = await posts.build('2026-11-18', '10:00', at('2026-11-18', '10:00'));
  assert.match(wed.texts[0], /День коллабораций/);
  assert.match(wed.texts[0], /В клубе уже 0 коллабораций/);
  assert.match((await posts.build('2026-11-20', '10:00', at('2026-11-20', '10:00'))).texts[0], /день увидеть и признать объём/);
  assert.match((await posts.build('2026-11-21', '10:00', at('2026-11-21', '10:00'))).texts[0], /день возвращения к своему ресурсу/);
  assert.match((await posts.build('2026-11-22', '10:00', at('2026-11-22', '10:00'))).texts[0], /Ритуал внедрения помогает увидеть/);
  const sunday = (await posts.build('2026-11-22', '10:00', at('2026-11-22', '10:00'))).texts[0];
  assert.match(sunday, /за 10 участниц предусмотрен подарок — две недели клуба/);
  assert.match(sunday, /Когда присоединится 20-я, бот пришлёт доступ к анкете эксперта/);
  assert.match(sunday, /приглашения не гарантируют назначение на эфир/);
  world.kv.set('stats:club:magic:2026-11-21', '3');
  assert.match((await posts.build('2026-11-22', '20:00', at('2026-11-22', '20:00'))).texts[0], /было 3 историй волшебства/);

  const announce = (await posts.build('2026-11-18', '17:00', at('2026-11-18', '17:00'))).texts[0];
  assert.match(announce, /Завтра встречаемся на двухнедельном нетворкинге/);
  assert.match(announce, /Четверг, 12:00–16:00 по Москве/);
  const report = (await posts.build('2026-11-19', '10:00', at('2026-11-19', '10:00'))).texts[0];
  assert.match(report, /Две недели в клубе «Наполнение» — замечаем, что создали вместе/);
  assert.match(report, /Коллабораций: 0/);
  assert.match(report, /Сегодня в 12:00 состоится клубный нетворкинг/);
  const call = (await posts.build('2026-11-19', '11:50', at('2026-11-19', '11:50'))).texts[0];
  assert.match(call, /Через 10 минут начинаем нетворкинг/);
  assert.match(call, /ссылка придёт перед стартом/);
  assert.equal((await posts.build('2026-11-19', '10:05', at('2026-11-19', '10:05'))).skipped, 'no_experts');
  assert.match((await posts.build('2026-11-22', '10:00', at('2026-11-22', '10:00'))).texts[0], /две недели клуба 🎁/);
  assert.match((await posts.build('2026-11-23', '10:00', at('2026-11-23', '10:00'))).texts[0], /Новое ДА|новая неделя наполнения|Доброе утро, наполненная/);
});

test('a new club member arriving by chat_member update is welcomed in the group', async () => {
  const world = createWorld();
  await call(webhook, { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'test-webhook-secret' }, body: { chat_member: { chat: CLUB, date: 1, old_chat_member: { status: 'left', user: { id: 21 } }, new_chat_member: { status: 'member', user: { id: 21, first_name: 'Вера' } } } } });
  assert.match(toClub(world).at(-1).text, /^Вера, добро пожаловать в клуб «Наполнение»/);
});

test('replies to «Волшебство дня» are counted for Sunday', async () => {
  const world = createWorld();
  await posts.publish('2026-11-07', '20:00', at('2026-11-07', '20:00'));
  const magicId = 100 + world.telegramCalls.length;
  const deliver = (message) => call(webhook, { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'test-webhook-secret' }, body: { message: { chat: CLUB, ...message } } });
  await deliver({ from: { id: 1 }, text: 'Сегодня подписала договор!', reply_to_message: { message_id: magicId } });
  await deliver({ from: { id: 2 }, text: 'Просто привет' });
  await deliver({ from: { id: 3 }, text: 'Встретила подругу детства #волшебстводня' });
  const sunday = (await posts.build('2026-11-08', '20:00', Date.now())).texts[0];
  assert.match(sunday, /было 2 историй волшебства/);
});
