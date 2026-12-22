const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const apiSource = readFileSync(join(__dirname, '../static/js/api.js'), 'utf8');
const source = readFileSync(join(__dirname, '../static/js/lottery.js'), 'utf8');
const storage = new Map();
const config = {
    venue: {
        lottery_courts: ['Court 4', 'Court 5', 'Court 6', 'Court 7'],
        slots: [
            { key: 'slot1', label: '18:00 - 20:00', start_hour: 18, end_hour: 20 },
            { key: 'slot2', label: '20:00 - 22:00', start_hour: 20, end_hour: 22 },
        ],
    },
    lottery: {
        accounts: ['A', 'B', 'C', 'D', 'E'].map(label => ({ label })),
        tickets_per_account: 10,
        max_tickets_per_pool: 5,
    },
};
const windowStub = {
    APP_BOOTSTRAP: { config },
    fetch: async () => { throw new Error('network disabled in tests'); },
    location: { href: 'http://localhost/', origin: 'http://localhost' },
};
const context = vm.createContext({
    assert, console, Date, window: windowStub,
    localStorage: {
        getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key),
    },
    document: { addEventListener() {}, getElementById: () => null, querySelectorAll: () => [] },
    getMonthData: () => ({ id: '2026-10' }),
    normalizeCourtDateValue: value => value.split(' ')[0],
    normalizeMonthString: value => value,
});
vm.runInContext(apiSource, context);
context.showToast = () => {}; // no page to show it on
vm.runInContext(source.slice(source.indexOf('const LOTTERY_WEEKDAY_KEY'),
    source.indexOf("window.addEventListener('load', initLotteryWeekdayFilters)")), context);
vm.runInContext(`
    const month = '2026-10';
    const rows = buildZeroLotteryRows(month);
    rows[0].slot1['Court 4'] = 1;
    saveAccountPlanRows(month, rows);
    let plan = getAccountAssignmentPlan(month, rows);
    assert.equal(plan.accounts.length, 5);
    assert.equal(getStrategyTicketBudget(), 50);
    assert.equal(moveAccountTicket(month, 'A', 0, 'E'), true);
    plan = getAccountAssignmentPlan(month, getStoredAccountPlanRows(month));
    assert.equal(plan.accounts[4].ticketsUsed, 1);
    assert.equal(plan.accounts[0].ticketsUsed, 0);
    assert.equal(getAccountAssignmentPlan('2026-11', rows).accounts[0].ticketsUsed, 1);

    // Any plan that fits the accounts' total room is placed completely, never the same pool twice.
    let seed = 7;
    const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let round = 0; round < 300; round++) {
        const trial = buildZeroLotteryRows(month);
        let left = 50;
        while (left > 0) {
            const slot = trial[random(10)][random(2) ? 'slot1' : 'slot2'];
            const court = LOTTERY_COURTS[random(4)];
            if (slot[court] < 5) { slot[court] += 1; left -= 1; }
        }
        const packed = buildAccountAssignmentsFromRows(trial);
        assert.equal(packed.unassigned.length, 0);
        packed.accounts.forEach((account) => {
            assert.equal(account.assignments.length, 10);
            assert.equal(new Set(account.assignments.map((t) => t.date + t.time + t.court)).size, 10);
        });
    }

    // Two full accounts can exchange tickets without changing total bids.
    const fullRows = buildZeroLotteryRows(month);
    for (let i = 0; i < 20; i++) fullRows[i].slot1['Court 4'] = 1;
    saveAccountPlanRows(month, fullRows);
    plan = getAccountAssignmentPlan(month, fullRows);
    const a = plan.accounts.find(account => account.ticketsUsed === 10);
    const b = plan.accounts.find(account => account !== a && account.ticketsUsed === 10);
    const first = a.assignments[0].date;
    const second = b.assignments[0].date;
    assert.equal(moveAccountTicket(month, a.account, 0, b.account), false);
    assert.equal(moveAccountTicket(month, a.account, 0, b.account, 0), true);
    plan = getAccountAssignmentPlan(month, fullRows);
    assert.equal(plan.accounts.find(account => account.account === a.account).assignments[0].date, second);
    assert.equal(plan.accounts.find(account => account.account === b.account).assignments[0].date, first);
    assert.deepEqual(getStoredAccountPlanRows(month), fullRows);

    // Reordering within a full account preserves tickets and persists the order.
    const beforeOrder = plan.accounts.find(account => account.account === a.account).assignments.map(createStrategyPoolKey);
    const readOrder = () => getAccountAssignmentPlan(month, fullRows).accounts
        .find(account => account.account === a.account).assignments.map(createStrategyPoolKey);
    assert.equal(moveAccountTicket(month, a.account, 0, a.account, 2), true);
    assert.deepEqual(readOrder(), [beforeOrder[1], beforeOrder[2], beforeOrder[0], ...beforeOrder.slice(3)]);
    assert.equal(moveAccountTicket(month, a.account, 2, a.account, 0), true);
    assert.deepEqual(readOrder(), beforeOrder);
    assert.equal(moveAccountTicket(month, a.account, 0, a.account), true);
    assert.deepEqual(readOrder(), [...beforeOrder.slice(1), beforeOrder[0]]);
    const finalOrder = readOrder();
    assert.equal(moveAccountTicket(month, a.account, 0, a.account, 0), false);
    assert.equal(moveAccountTicket(month, a.account, 0, a.account, 99), false);
    assert.deepEqual(readOrder(), finalOrder);
    assert.deepEqual(getStoredAccountPlanRows(month), fullRows);

    // Changing the distribution resets manual owners.
    fullRows[20].slot1['Court 4'] = 1;
    saveAccountPlanRows(month, fullRows);
    assert.equal(localStorage.getItem(accountAssignmentStorageKey(month)), null);

    const duplicateRows = buildZeroLotteryRows(month);
    duplicateRows[0].slot1['Court 4'] = 2;
    saveAccountPlanRows(month, duplicateRows);
    assert.equal(moveAccountTicket(month, 'A', 0, 'B'), false);
    assert.equal(moveAccountTicket(month, 'A', 99, 'E'), false);

    // All fifty tickets fit, with five distinct accounts per pool.
    const fifty = buildZeroLotteryRows(month);
    for (let i = 0; i < 10; i++) fifty[i].slot1['Court 4'] = 5;
    const capacity = buildAccountAssignmentsFromRows(fifty);
    assert.equal(capacity.unassigned.length, 0);
    assert(capacity.accounts.every(account => account.ticketsUsed === 10));
    // Packing: one court per account where possible, dates in order, a pool never twice in one account.
    const mixed = buildZeroLotteryRows(month);
    [0, 1, 2, 3, 4, 5].forEach((i) => { mixed[i].slot1['Court 5'] = 2; });
    [0, 1, 2].forEach((i) => { mixed[i].slot2['Court 5'] = 1; mixed[i].slot1['Court 6'] = 1; });
    const packed = buildAccountAssignmentsFromRows(mixed);
    assert.equal(packed.unassigned.length, 0);
    // Court 5: 9 distinct pools (6 前半 + 3 後半) -> a piece of 9 and a piece of 6. Court 6: 3.
    // With spare accounts every piece gets its own account, so each account holds a single court.
    const sizes = packed.accounts.map((account) => account.ticketsUsed);
    assert.equal(sizes.join(','), '9,6,3,0,0');
    assert.equal(packed.accounts[0].assignments.filter((item) => item.court === 'Court 5').length, 9);
    assert(packed.accounts.filter((account) => account.ticketsUsed > 0)
        .every((account) => new Set(account.assignments.map((item) => item.court)).size === 1));

    // When accounts run out, small courts are combined instead of spreading one court around.
    const tight = buildZeroLotteryRows(month);
    for (let i = 0; i < 10; i++) { tight[i].slot1['Court 5'] = 1; tight[i].slot2['Court 5'] = 1; }
    for (let i = 0; i < 10; i++) { tight[i].slot1['Court 6'] = 1; tight[i].slot2['Court 6'] = 1; }
    for (let i = 0; i < 5; i++) { tight[i].slot1['Court 4'] = 1; tight[i].slot1['Court 7'] = 1; }
    const tightPlan = buildAccountAssignmentsFromRows(tight);
    assert.equal(tightPlan.unassigned.length, 0);
    const courtSets = tightPlan.accounts.map((account) => [...new Set(account.assignments.map((item) => item.court))].join('+'));
    assert.equal(courtSets.join(' | '), 'Court 4+Court 7 | Court 5 | Court 5 | Court 6 | Court 6');
    packed.accounts.forEach((account) => {
        const courts = account.assignments.map((item) => item.court);
        assert.deepEqual(courts, [...courts].sort(), 'grouped by court');
        LOTTERY_COURTS.forEach((court) => {
            const dates = account.assignments.filter((item) => item.court === court).map((item) => item.date);
            assert.deepEqual(dates, [...dates].sort(), 'dates in order within a court');
        });
    });
    packed.accounts.forEach((account) => {
        const keys = account.assignments.map((item) => item.date + '|' + item.time + '|' + item.court);
        assert.equal(new Set(keys).size, keys.length, 'no repeated pool in one account');
    });
    assert.equal(slotHalfLabel('18:00-20:00'), '前半');
    assert.equal(slotHalfLabel('slot2'), '後半');
    console.log('PASS: move, swap, same-account reorder, persistence, month isolation, reset, duplicate protection, capacity, court-grouped packing');
`, context);
