// ==========================================
// 練球日曆：所有人都看得到哪天練球、幾點，旁邊對照場單抽到的場地。
// 隊長可以排這個月和下個月：點日期 → 不練 / 18:00–22:00 / 自訂時間。
// ==========================================

const practiceCalState = { month: '', months: [], data: {}, selected: '' };
const PC_WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

function pcMonthId(offset = 0) {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function pcFmt(minutes) {
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function pcShort(minutes) {
    return minutes % 60 ? pcFmt(minutes) : String(minutes / 60);
}

function pcSlotNames(count) {
    return count === 2 ? ['前', '後'] : Array.from({ length: count }, (_, i) => String(i + 1));
}

async function initPracticeCalendar() {
    if (!document.getElementById('practice-calendar')) return;
    practiceCalState.months = [pcMonthId(0), pcMonthId(1)];
    if (!practiceCalState.months.includes(practiceCalState.month)) practiceCalState.month = practiceCalState.months[0];
    await loadPracticeCalendar(practiceCalState.month);
}

async function loadPracticeCalendar(month) {
    const root = document.getElementById('practice-calendar');
    practiceCalState.month = month;
    try {
        practiceCalState.data[month] = await apiJson(`/api/practice_calendar?month=${month}`);
        renderPracticeCalendar();
    } catch (error) {
        root.innerHTML = `<p class="strategy-note">${escapeHtml(error.message)}</p>`;
    }
}

function pcCanEdit(data) {
    return isCaptainRole() && data?.editable;
}

function renderPracticeCalendar() {
    const root = document.getElementById('practice-calendar');
    const data = practiceCalState.data[practiceCalState.month];
    if (!root || !data) return;
    const editable = pcCanEdit(data);
    const names = pcSlotNames(data.slots.length);
    const first = new Date(`${data.month}-01T00:00:00`);
    const blanks = Array.from({ length: first.getDay() }, () => '<span class="pc-day pc-day--blank" aria-hidden="true"></span>').join('');
    const practiceCount = data.days.filter((d) => d.practice).length;
    const mismatch = data.days.filter((d) => d.date >= data.today && d.practice && !Object.keys(d.courts).length).length;

    const cells = data.days.map((day) => {
        const dayNum = Number(day.date.slice(8));
        const courts = data.slots.map((slot, i) => {
            const got = day.courts[slot.key] || [];
            return `<span class="pc-court${got.length ? ' is-won' : ''}">${names[i]}${got.length ? escapeHtml(got.join('、')) : '×'}</span>`;
        }).join('');
        const anyCourt = Object.keys(day.courts).length > 0;
        const classes = ['pc-day',
            day.practice ? 'is-practice' : 'is-off',
            day.date === data.today ? 'is-today' : '',
            day.date < data.today ? 'is-past' : '',
            day.date === practiceCalState.selected ? 'is-selected' : '',
            !day.practice && anyCourt ? 'has-spare-court' : ''].filter(Boolean).join(' ');
        const weekday = PC_WEEKDAYS[new Date(`${day.date}T00:00:00`).getDay()];
        const label = `${Number(day.date.slice(5, 7))}/${dayNum}（${weekday}）${day.practice ? `練球 ${pcFmt(day.start_min)}–${pcFmt(day.end_min)}` : '不練'}`;
        const inner = `
            <span class="pc-day__num">${dayNum}</span>
            ${day.practice ? `<span class="pc-day__time">${pcShort(day.start_min)}–${pcShort(day.end_min)}</span>` : ''}
            ${day.practice || anyCourt ? `<span class="pc-day__courts">${courts}</span>` : ''}`;
        return editable
            ? `<button type="button" class="${classes}" aria-label="${escapeHtml(label)}" aria-pressed="${day.date === practiceCalState.selected}" onclick="selectPracticeDay('${day.date}')">${inner}</button>`
            : `<div class="${classes}" title="${escapeHtml(label)}">${inner}</div>`;
    }).join('');

    const tabs = practiceCalState.months.map((month) => `
        <button type="button" role="tab" class="pc-tab${month === data.month ? ' is-active' : ''}" aria-selected="${month === data.month}" onclick="loadPracticeCalendar('${month}')">${Number(month.slice(5))} 月</button>`).join('');

    root.innerHTML = `
        <div class="pc-head">
            <div>
                <h3 class="pc-title">練球日曆</h3>
                <p class="pc-sub">${practiceCount ? `這個月練 ${practiceCount} 次` : '這個月還沒排練球'}${data.configured ? '' : '（依每週固定練球日）'}${mismatch ? `・<strong>${mismatch} 天場單還沒抽到場</strong>` : ''}</p>
            </div>
            <div class="pc-tabs" role="tablist" aria-label="月份">${tabs}</div>
        </div>
        <div class="pc-legend">
            <span><i class="pc-key pc-key--practice"></i>練球</span>
            <span><i class="pc-key pc-key--court"></i>場單抽到的場（${names.join('／')}）</span>
            <span><i class="pc-key pc-key--spare"></i>有場但沒排練球</span>
            ${editable ? '<span class="pc-legend__hint"><i class="fas fa-hand-pointer"></i> 點日期排練球</span>' : ''}
        </div>
        <div class="pc-grid" role="grid">
            ${PC_WEEKDAYS.map((w) => `<span class="pc-weekday">${w}</span>`).join('')}
            ${blanks}${cells}
        </div>
        ${editable ? `<div class="pc-editor" id="pc-editor">${renderPracticeDayEditor(data)}</div>` : ''}`;
}

function pcTimeOptions(selected) {
    const out = [];
    for (let t = 6 * 60; t <= 24 * 60; t += 30) out.push(`<option value="${pcFmt(t)}" ${t === selected ? 'selected' : ''}>${pcFmt(t)}</option>`);
    return out.join('');
}

function renderPracticeDayEditor(data) {
    const day = data.days.find((d) => d.date === practiceCalState.selected);
    if (!day) {
        return `<div class="pc-editor__empty">
            <span>點日曆上的日期，設定要不要練、幾點練。</span>
            ${data.configured ? `<button type="button" class="link-btn" onclick="resetPracticeMonth('${data.month}')">恢復成每週固定練球日</button>` : ''}
        </div>`;
    }
    const def = data.default;
    const isDefault = day.practice && day.start_min === def.start_min && day.end_min === def.end_min;
    const isCustom = day.practice && !isDefault;
    const weekday = PC_WEEKDAYS[new Date(`${day.date}T00:00:00`).getDay()];
    return `
        <div class="pc-editor__date">${Number(day.date.slice(5, 7))}/${Number(day.date.slice(8))}（${weekday}）</div>
        <div class="pc-seg" role="radiogroup" aria-label="這天">
            <button type="button" role="radio" aria-checked="${!day.practice}" class="pc-seg__btn${!day.practice ? ' is-active' : ''}" onclick="savePracticeDay('${day.date}', false)">不練</button>
            <button type="button" role="radio" aria-checked="${isDefault}" class="pc-seg__btn${isDefault ? ' is-active' : ''}" onclick="savePracticeDay('${day.date}', true, '${pcFmt(def.start_min)}', '${pcFmt(def.end_min)}')">${pcFmt(def.start_min)}–${pcFmt(def.end_min)}</button>
            <button type="button" role="radio" aria-checked="${isCustom}" class="pc-seg__btn${isCustom ? ' is-active' : ''}" onclick="document.getElementById('pc-custom').hidden = false">自訂</button>
        </div>
        <form id="pc-custom" class="pc-custom" ${isCustom ? '' : 'hidden'} onsubmit="event.preventDefault(); savePracticeDay('${day.date}', true, this.start.value, this.end.value)">
            <select name="start" aria-label="開始">${pcTimeOptions(day.start_min)}</select>
            <span>到</span>
            <select name="end" aria-label="結束">${pcTimeOptions(day.end_min)}</select>
            <button type="submit" class="court-btn court-btn--primary">儲存</button>
        </form>`;
}

function selectPracticeDay(date) {
    practiceCalState.selected = practiceCalState.selected === date ? '' : date;
    renderPracticeCalendar();
}

async function savePracticeDay(date, practice, start, end) {
    try {
        await apiJson(`/api/practice_calendar/${date}`, { method: 'PUT', body: practice ? { practice, start, end } : { practice } });
        await loadPracticeCalendar(practiceCalState.month);
        if (typeof loadMemberHome === 'function') loadMemberHome({ keepFeed: true });
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function resetPracticeMonth(month) {
    if (!confirm('這個月改回每週固定的練球日？你在日曆上的調整會清掉。')) return;
    try {
        practiceCalState.data[month] = await apiJson(`/api/practice_calendar/${month}/reset`, { method: 'POST' });
        await loadPracticeCalendar(month);
        if (typeof loadMemberHome === 'function') loadMemberHome({ keepFeed: true });
    } catch (error) {
        showToast(error.message, 'error');
    }
}
