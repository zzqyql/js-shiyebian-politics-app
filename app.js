const STORAGE_KEY = 'js_syb_politics_v1';
const BACKUP_FORMAT = 'js-syb-politics-progress';
const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

const state = {
  manifest: null,
  datasets: new Map(),
  allQuestions: [],
  activeTab: 'home',
  view: 'tab', // 'tab' | 'quiz' | 'flashcards'
  quizTitle: '',
  quizList: [],
  quizIndex: 0,
  answered: null,
  fcTitle: '',
  fcList: [],
  fcIndex: 0,
  fcFlipped: false,
  user: loadUserData(),
};

function emptyUserData() {
  return {
    answeredMap: {}, // qid -> { correct: boolean, count: number }
    mistakes: [],
    favorites: [],
  };
}

function loadUserData() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return {
          answeredMap: parsed.answeredMap && typeof parsed.answeredMap === 'object' && !Array.isArray(parsed.answeredMap)
            ? parsed.answeredMap
            : {},
          mistakes: Array.isArray(parsed.mistakes) ? [...new Set(parsed.mistakes.filter((id) => typeof id === 'string'))] : [],
          favorites: Array.isArray(parsed.favorites) ? [...new Set(parsed.favorites.filter((id) => typeof id === 'string'))] : [],
        };
      }
    }
  } catch (e) {}
  return emptyUserData();
}

function saveUserData() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.user));
}

function resolveSources(sourceRefs, catalog) {
  if (!Array.isArray(sourceRefs) || !catalog || typeof catalog !== 'object') return [];
  return sourceRefs
    .map((ref) => catalog[ref])
    .filter((source) => source && typeof source.label === 'string' && typeof source.url === 'string');
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

function renderSourceLinks(sources) {
  if (!Array.isArray(sources)) return '';
  const links = sources.map((source) => {
    try {
      const url = new URL(source.url);
      if (url.protocol !== 'https:') return '';
      return `<a href="${escapeHtml(url.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(source.label)}</a>`;
    } catch (e) {
      return '';
    }
  }).filter(Boolean);
  if (!links.length) return '';
  return `<div class="source-links"><strong>来源：</strong>${links.join(' · ')}</div>`;
}

function exportUserData() {
  const backup = {
    format: BACKUP_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    user: state.user,
  };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `su-bian-politics-progress-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sanitizeImportedUserData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('invalid user data');
  }

  const validIds = new Set(state.allQuestions.map((question) => question.id));
  const answeredMap = {};
  if (data.answeredMap && typeof data.answeredMap === 'object' && !Array.isArray(data.answeredMap)) {
    Object.entries(data.answeredMap).forEach(([id, result]) => {
      if (!validIds.has(id) || !result || typeof result.correct !== 'boolean') return;
      answeredMap[id] = {
        correct: result.correct,
        count: Number.isInteger(result.count) && result.count >= 0 ? result.count : 0,
      };
    });
  }

  const cleanIds = (ids) => Array.isArray(ids)
    ? [...new Set(ids.filter((id) => typeof id === 'string' && validIds.has(id)))]
    : [];

  return {
    answeredMap,
    mistakes: cleanIds(data.mistakes),
    favorites: cleanIds(data.favorites),
  };
}

async function importUserData(file) {
  try {
    const backup = JSON.parse(await file.text());
    if (backup?.format !== BACKUP_FORMAT || backup?.version !== 1) {
      throw new Error('unsupported backup');
    }
    const imported = sanitizeImportedUserData(backup.user);
    if (!window.confirm('导入将替换这台设备当前的学习进度，确定继续吗？')) return;
    state.user = imported;
    saveUserData();
    render();
    window.alert('学习进度已导入。');
  } catch (e) {
    window.alert('无法导入该备份。请选择本 APP 导出的有效 JSON 文件。');
  }
}

async function init() {
  const main = document.getElementById('mainContent');
  main.innerHTML = '<div class="card empty-state" role="status">正在载入题库…</div>';

  try {
    const manifestResponse = await fetch('./data/manifest.json');
    if (!manifestResponse.ok) throw new Error('manifest unavailable');
    state.manifest = await manifestResponse.json();
    if (!Array.isArray(state.manifest.politicsFiles) || !Array.isArray(state.manifest.currentAffairsMonths)) {
      throw new Error('invalid manifest');
    }

    // 仅在官方考试日期确认后显示倒计时，避免把推测日期当成正式安排。
    const countdownBadge = document.getElementById('countdownBadge');
    if (state.manifest.targetDate) {
      const target = new Date(`${state.manifest.targetDate}T09:00:00`);
      if (!Number.isNaN(target.getTime())) {
        const diffDays = Math.max(0, Math.ceil((target - new Date()) / (1000 * 60 * 60 * 24)));
        countdownBadge.textContent = `距考试 ${diffDays} 天`;
      } else {
        countdownBadge.textContent = state.manifest.targetDateNotice || '考试日期待公布';
      }
    } else {
      countdownBadge.textContent = state.manifest.targetDateNotice || '考试日期待公布';
    }

    // 预加载全部题库，确保模块列表和错题汇总使用同一份数据。
    const files = [...state.manifest.politicsFiles, ...state.manifest.currentAffairsMonths];
    const loaded = await Promise.all(files.map(async (item) => {
      if (!item?.id || !item?.file) throw new Error('invalid dataset entry');
      const response = await fetch(item.file);
      if (!response.ok) throw new Error('dataset unavailable');
      const data = await response.json();
      if (!Array.isArray(data.questions) || !Array.isArray(data.flashcards)) {
        throw new Error('invalid dataset');
      }
      return { id: item.id, data };
    }));

    state.datasets.clear();
    state.allQuestions = [];
    loaded.forEach(({ id, data }) => {
      const sourceCatalog = data.sources || {};
      const normalizedData = {
        ...data,
        questions: data.questions.map((q) => ({
          ...q,
          _sources: resolveSources(q.sourceRefs, sourceCatalog),
        })),
        flashcards: data.flashcards.map((card) => ({
          ...card,
          _sources: resolveSources(card.sourceRefs, sourceCatalog),
        })),
      };
      state.datasets.set(id, normalizedData);
      normalizedData.questions.forEach((q) => state.allQuestions.push({ ...q, _module: normalizedData.title }));
    });
  } catch (e) {
    main.innerHTML = `
      <div class="card empty-state">
        <h2>题库暂时无法载入</h2>
        <p>请检查网络后重试。已缓存的题库在离线时也可以使用。</p>
        <button class="btn btn-primary" id="retryLoadBtn">重新加载</button>
      </div>
    `;
    document.getElementById('retryLoadBtn')?.addEventListener('click', () => window.location.reload());
    return;
  }

  bindEvents();
  render();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

function bindEvents() {
  document.getElementById('backBtn').addEventListener('click', () => {
    state.view = 'tab';
    render();
  });

  document.querySelectorAll('.tab-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.tab;
      state.view = 'tab';
      render();
    });
  });
}

function startQuiz(title, questions) {
  state.quizTitle = title;
  state.quizList = questions;
  state.quizIndex = 0;
  state.answered = null;
  state.view = 'quiz';
  render();
}

function startFlashcards(title, cards) {
  state.fcTitle = title;
  state.fcList = cards;
  state.fcIndex = 0;
  state.fcFlipped = false;
  state.view = 'flashcards';
  render();
}

function render() {
  const main = document.getElementById('mainContent');
  const backBtn = document.getElementById('backBtn');
  const titleEl = document.getElementById('pageTitle');
  const tabbar = document.getElementById('tabbar');

  document.querySelectorAll('.tab-item').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === state.activeTab && state.view === 'tab');
  });

  if (state.view === 'quiz') {
    backBtn.classList.remove('hidden');
    tabbar.classList.add('hidden');
    titleEl.textContent = state.quizTitle;
    main.innerHTML = renderQuiz();
    bindQuizEvents();
    return;
  }

  if (state.view === 'flashcards') {
    backBtn.classList.remove('hidden');
    tabbar.classList.add('hidden');
    titleEl.textContent = state.fcTitle;
    main.innerHTML = renderFlashcards();
    bindFlashcardEvents();
    return;
  }

  backBtn.classList.add('hidden');
  tabbar.classList.remove('hidden');

  if (state.activeTab === 'home') {
    titleEl.textContent = '苏编政治通';
    main.innerHTML = renderHome();
    bindModuleButtons();
  } else if (state.activeTab === 'current') {
    titleEl.textContent = '江苏时政热点';
    main.innerHTML = renderCurrentAffairs();
    bindModuleButtons();
  } else if (state.activeTab === 'mistakes') {
    titleEl.textContent = '错题本';
    main.innerHTML = renderQuestionCollection(state.user.mistakes, '还没有错题，继续保持！');
    bindCollectionEvents();
  } else if (state.activeTab === 'favorites') {
    titleEl.textContent = '我的收藏';
    main.innerHTML = renderQuestionCollection(state.user.favorites, '还没有收藏题目，刷题时可点星标收藏。');
    bindCollectionEvents();
  }
}

function renderHome() {
  const totalDone = Object.keys(state.user.answeredMap).length;
  const totalCorrect = Object.values(state.user.answeredMap).filter((x) => x.correct).length;
  const acc = totalDone ? Math.round((totalCorrect / totalDone) * 100) : 0;

  const cardsHtml = state.manifest.politicsFiles.map((item) => {
    const d = state.datasets.get(item.id);
    return `
      <div class="card">
        <div class="module-item">
          <div class="module-info">
            <h3>${item.title}</h3>
            <p>${item.subtitle}</p>
          </div>
          <span class="badge">${d?.questions?.length || 0}题 / ${d?.flashcards?.length || 0}卡</span>
        </div>
        <div class="module-actions">
          <button class="btn btn-primary" data-quiz="${item.id}">开始刷题</button>
          <button class="btn btn-soft" data-fc="${item.id}">背诵卡片</button>
        </div>
      </div>
    `;
  }).join('');

  return `
    <div class="card hero">
      <div class="hero-sub">江苏省事业编统考 · 政治模块首期</div>
      <div class="hero-title">政治模块复习</div>
      <div class="hero-sub">首期题库持续补充，考试日期以官方公告为准。</div>
      <div class="stats-row">
        <div class="stat-box">
          <div class="stat-num">${totalDone}</div>
          <div class="stat-label">已刷题数</div>
        </div>
        <div class="stat-box">
          <div class="stat-num">${acc}%</div>
          <div class="stat-label">正确率</div>
        </div>
        <div class="stat-box">
          <div class="stat-num">${state.user.mistakes.length}</div>
          <div class="stat-label">待清错题</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="module-info">
        <h3>学习进度备份</h3>
        <p>进度保存在当前浏览器，可导出文件后再导入到另一台设备。</p>
      </div>
      <div class="module-actions">
        <button class="btn btn-soft" id="exportProgressBtn">导出进度</button>
        <button class="btn btn-outline" id="importProgressBtn">导入备份</button>
        <input id="importProgressInput" class="hidden" type="file" accept=".json,application/json" aria-label="选择学习进度备份文件" />
      </div>
    </div>

    <div class="section-title">
      <span>基础理论板块</span>
      <span class="small-note">含组合序号与诗词古语</span>
    </div>
    ${cardsHtml}

    <div class="card">
      <div class="module-info">
        <h3>政治与时政混合练习</h3>
        <p>混合当前已收录的马哲、习思想与江苏时政题目</p>
      </div>
      <div class="module-actions">
          <button class="btn btn-primary" id="startAllQuiz">开始混合练习（${state.allQuestions.length}题）</button>
      </div>
    </div>
  `;
}

function renderCurrentAffairs() {
  const listHtml = state.manifest.currentAffairsMonths.map((item) => {
    const d = state.datasets.get(item.id);
    return `
      <div class="card">
        <div class="module-item">
          <div class="module-info">
            <h3>${item.title}</h3>
            <p>${item.subtitle}</p>
          </div>
          <span class="badge">${d?.questions?.length || 0}题 / ${d?.flashcards?.length || 0}卡</span>
        </div>
        <div class="small-note">${d?.note || ''}</div>
        <div class="module-actions">
          <button class="btn btn-primary" data-quiz="${item.id}">刷本月时政</button>
          <button class="btn btn-soft" data-fc="${item.id}">背诵要点</button>
        </div>
      </div>
    `;
  }).join('');

  return `
    <div class="card">
      <div class="module-info">
        <h3>📅 按月扩充江苏与国家时政</h3>
        <p>收录国家级重大会议、政策与江苏本地时政。新增月份后会显示在这里。</p>
      </div>
    </div>
    ${listHtml}
  `;
}

function renderQuestionCollection(idList, emptyText) {
  const items = idList.map((id) => state.allQuestions.find((q) => q.id === id)).filter(Boolean);
  if (!items.length) {
    return `<div class="card empty-state">${emptyText}</div>`;
  }
  return `
    <div class="card">
      <button class="btn btn-primary" id="practiceCollection" style="width:100%">重刷全部（${items.length}题）</button>
    </div>
    ${items.map((q) => `
      <div class="card">
        <div class="pill-row">
          <span class="pill">${q._module}</span>
          ${(q.tags || []).map((t) => `<span class="pill ${t.includes('组合') ? 'combo' : ''}">${t}</span>`).join('')}
        </div>
        <p class="question-stem">${q.stem}</p>
        <div class="analysis-box"><strong>答案：${LETTERS[q.answer]}</strong><br/>${q.analysis}</div>
        ${renderSourceLinks(q._sources)}
      </div>
    `).join('')}
  `;
}

function bindModuleButtons() {
  document.querySelectorAll('[data-quiz]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const d = state.datasets.get(btn.dataset.quiz);
      if (d?.questions?.length) startQuiz(d.title, d.questions);
    });
  });
  document.querySelectorAll('[data-fc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const d = state.datasets.get(btn.dataset.fc);
      if (d?.flashcards?.length) startFlashcards(d.title, d.flashcards);
    });
  });
  const allBtn = document.getElementById('startAllQuiz');
  if (allBtn) {
    allBtn.addEventListener('click', () => startQuiz('政治与时政混合练习', state.allQuestions));
  }

  document.getElementById('exportProgressBtn')?.addEventListener('click', exportUserData);
  const importButton = document.getElementById('importProgressBtn');
  const importInput = document.getElementById('importProgressInput');
  importButton?.addEventListener('click', () => importInput?.click());
  importInput?.addEventListener('change', async () => {
    const [file] = importInput.files || [];
    if (file) await importUserData(file);
    importInput.value = '';
  });
}

function bindCollectionEvents() {
  const btn = document.getElementById('practiceCollection');
  if (btn) {
    const idList = state.activeTab === 'mistakes' ? state.user.mistakes : state.user.favorites;
    const items = idList.map((id) => state.allQuestions.find((q) => q.id === id)).filter(Boolean);
    btn.addEventListener('click', () => startQuiz(state.activeTab === 'mistakes' ? '错题重练' : '收藏重练', items));
  }
}

function renderQuiz() {
  const q = state.quizList[state.quizIndex];
  if (!q) return `<div class="card empty-state">题目已全部完成！</div>`;
  const isFav = state.user.favorites.includes(q.id);
  const done = state.answered !== null;

  return `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <span class="badge">第 ${state.quizIndex + 1} / ${state.quizList.length} 题</span>
        <button class="btn btn-outline" id="favBtn" style="flex:0 0 auto;padding:6px 12px;font-size:12px;">
          ${isFav ? '★ 已收藏' : '☆ 收藏'}
        </button>
      </div>
      <div class="pill-row">
        ${(q.tags || []).map((t) => `<span class="pill ${t.includes('组合') ? 'combo' : ''}">${t}</span>`).join('')}
      </div>
      <p class="question-stem">${q.stem}</p>
      <div class="option-list">
        ${q.options.map((opt, idx) => {
          let cls = 'option-btn';
          if (done) {
            if (idx === q.answer) cls += ' correct';
            else if (idx === state.answered) cls += ' wrong';
          }
          return `
            <button class="${cls}" data-opt="${idx}" ${done ? 'disabled' : ''}>
              <span class="opt-key">${LETTERS[idx]}.</span>
              <span>${opt}</span>
            </button>
          `;
        }).join('')}
      </div>
      ${done ? `
        <div class="analysis-box">
          <strong>${state.answered === q.answer ? '回答正确 ✓' : `回答错误 ✗（正确答案：${LETTERS[q.answer]}）`}</strong>
          <div style="margin-top:6px;">${q.analysis}</div>
        </div>
        ${renderSourceLinks(q._sources)}
      ` : ''}
      <div class="quiz-footer">
        <button class="btn btn-outline" id="prevQ" ${state.quizIndex === 0 ? 'disabled' : ''}>上一题</button>
        <button class="btn btn-primary" id="nextQ">${state.quizIndex === state.quizList.length - 1 ? '完成返回' : '下一题'}</button>
      </div>
    </div>
  `;
}

function bindQuizEvents() {
  const q = state.quizList[state.quizIndex];
  document.querySelectorAll('[data-opt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.opt);
      state.answered = idx;
      const isCorrect = idx === q.answer;
      state.user.answeredMap[q.id] = { correct: isCorrect, count: (state.user.answeredMap[q.id]?.count || 0) + 1 };

      if (!isCorrect && !state.user.mistakes.includes(q.id)) {
        state.user.mistakes.push(q.id);
      } else if (isCorrect) {
        state.user.mistakes = state.user.mistakes.filter((id) => id !== q.id);
      }
      saveUserData();
      render();
    });
  });

  document.getElementById('favBtn')?.addEventListener('click', () => {
    if (state.user.favorites.includes(q.id)) {
      state.user.favorites = state.user.favorites.filter((id) => id !== q.id);
    } else {
      state.user.favorites.push(q.id);
    }
    saveUserData();
    render();
  });

  document.getElementById('prevQ')?.addEventListener('click', () => {
    if (state.quizIndex > 0) {
      state.quizIndex--;
      state.answered = null;
      render();
    }
  });

  document.getElementById('nextQ')?.addEventListener('click', () => {
    if (state.quizIndex < state.quizList.length - 1) {
      state.quizIndex++;
      state.answered = null;
      render();
    } else {
      state.view = 'tab';
      render();
    }
  });
}

function renderFlashcards() {
  const c = state.fcList[state.fcIndex];
  if (!c) return `<div class="card empty-state">暂无背诵卡片</div>`;

  return `
    <div style="margin-bottom:10px;">
      <span class="badge">卡片 ${state.fcIndex + 1} / ${state.fcList.length}</span>
    </div>
    <div class="card flashcard" id="fcBox">
      <div class="pill-row"><span class="pill">${c.tag}</span></div>
      <div class="fc-front">${c.front}</div>
      ${state.fcFlipped
        ? `<div class="fc-back">${c.back}</div>`
        : `<div class="fc-hint">点击卡片显示背诵要点</div>`}
      ${state.fcFlipped ? renderSourceLinks(c._sources) : ''}
    </div>
    <div class="quiz-footer">
      <button class="btn btn-outline" id="prevFc" ${state.fcIndex === 0 ? 'disabled' : ''}>上一张</button>
      <button class="btn btn-primary" id="nextFc">${state.fcIndex === state.fcList.length - 1 ? '完成返回' : '下一张'}</button>
    </div>
  `;
}

function bindFlashcardEvents() {
  document.getElementById('fcBox')?.addEventListener('click', () => {
    state.fcFlipped = !state.fcFlipped;
    render();
  });
  document.getElementById('prevFc')?.addEventListener('click', () => {
    if (state.fcIndex > 0) {
      state.fcIndex--;
      state.fcFlipped = false;
      render();
    }
  });
  document.getElementById('nextFc')?.addEventListener('click', () => {
    if (state.fcIndex < state.fcList.length - 1) {
      state.fcIndex++;
      state.fcFlipped = false;
      render();
    } else {
      state.view = 'tab';
      render();
    }
  });
}

init();
