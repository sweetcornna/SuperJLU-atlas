const { createGradeRules, importGrades } = require('../../vendor/core');
const config = require('../../config');
const storage = require('../../services/storage');
const { fromV1, selection, calculate } = require('../../utils/grades');
const ui = require('../../utils/ui');

Page({
  data: {
    search: '', terms: ['全部学期'], termIndex: 0, template: 'comprehensive', source: 'school',
    schemes: [], visible: [], summary: {}, ruleLabels: [], ruleIndex: 0, prefs: {}, importNote: ''
  },
  async onShow() {
    const app = getApp();
    await app.ready;
    if (app.startupError) return;
    const { mode, snapshot } = app.globalData;
    this.mode = mode;
    this.schoolGrades = fromV1(snapshot.grades || []);
    this.rules = createGradeRules(config.newGpaRule);
    this.ruleOptions = [{ id: 'auto', label: '按入学年级自动选择' }, ...this.rules.info];
    try {
      const [saved, schemes, imported, prefs] = await Promise.all([
        storage.get('selection.' + mode), storage.get('schemes.' + mode),
        storage.has('import.' + mode), storage.get('prefs.' + mode)
      ]);
      this.grades = this.schoolGrades;
      this.selected = selection(this.grades, saved);
      this.inferredCohort = snapshot.cohort ?? null;
      this.setData({
        mode, source: 'school', schemes: schemes || [], search: '', template: saved ? 'custom' : 'comprehensive',
        importedAvailable: !!imported, importNote: '', ruleLabels: this.ruleOptions.map(rule => rule.label)
      });
      this.savedPrefs = prefs || {};
      this.setPrefs(this.savedPrefs);
      this.setTerms();
      this.render();
    } catch (error) { ui.error(error); }
  },
  setTerms() {
    this.setData({ terms: ['全部学期', ...new Set(this.grades.map(g => g.term).filter(Boolean))], termIndex: 0 });
  },
  render() {
    const { search, terms, termIndex, prefs } = this.data;
    const query = search.toLowerCase();
    const summary = calculate(this.grades, this.selected, this.rules, prefs);
    const visible = this.grades.filter(g => (!query || g.name.toLowerCase().includes(query)) && (!termIndex || g.term === terms[termIndex]))
      .map(g => {
        const point = this.rules.pointOf(g, summary.rule, prefs.cohort);
        return {
          key: g.key, name: g.name, nature: g.nature, term: g.term, score: g.scoreText,
          checked: !!this.selected[g.key], failed: g.score !== null && g.score < 60,
          pointLabel: point === null ? '—' : Number(point.toFixed(2)).toString(),
          point_source: point === null ? 'missing' : summary.rule === 'reported' && g.reportedPoint !== null ? 'reported' : 'estimated',
          counted: g.credit > 0 && !g.passFail && (g.score !== null || point !== null), creditLabel: g.credit + ' 学分'
        };
      });
    const ruleLabel = this.rules.info.find(rule => rule.id === summary.rule).label;
    this.setData({ visible, summary, ruleLabel });
  },
  async select() {
    this.render();
    if (this.data.source === 'school') {
      try { await storage.set('selection.' + this.mode, { values: { ...this.selected } }); }
      catch (error) { ui.error(error); }
    }
  },
  setPrefs(prefs) {
    this.prefs = prefs;
    const effective = { gpaRule: prefs.gpaRule ?? 'auto', cohort: prefs.cohort ?? this.inferredCohort };
    this.setData({ prefs: effective, ruleIndex: this.ruleOptions.findIndex(rule => rule.id === effective.gpaRule) });
  },
  async savePrefs(patch) {
    const prefs = { ...this.prefs, ...patch };
    this.setPrefs(prefs);
    this.render();
    try {
      await storage.set('prefs.' + this.mode, prefs);
      this.savedPrefs = prefs;
    } catch (error) {
      if (this.prefs === prefs) { this.setPrefs(this.savedPrefs); this.render(); }
      ui.error(error);
    }
  },
  rule(e) { return this.savePrefs({ gpaRule: this.ruleOptions[Number(e.detail.value)].id }); },
  cohort(e) {
    const value = String(e.detail.value).trim();
    if (value && !/^(?:19|20)\d{2}$/.test(value)) return ui.error(new Error('请输入四位入学年份'));
    if (value) return this.savePrefs({ cohort: Number(value) });
    if (this.prefs.cohort !== undefined) return this.savePrefs({ cohort: undefined });
  },
  search(e) { this.setData({ search: e.detail.value }); this.render(); },
  term(e) { this.setData({ termIndex: Number(e.detail.value) }); this.render(); },
  template(e) {
    const template = e.currentTarget.dataset.template;
    this.selected = Object.fromEntries(this.grades.map(g => [g.key, g.builtin[template]]));
    this.setData({ template });
    return this.select();
  },
  toggle(e) {
    const key = e.currentTarget.dataset.key;
    this.selected[key] = !this.selected[key];
    this.setData({ template: 'custom' });
    return this.select();
  },
  save() {
    wx.showModal({
      title: '保存计算方案', editable: true, placeholderText: '例如：大二奖学金',
      success: async res => {
        const name = res.confirm && res.content?.trim().slice(0, 30);
        if (!name) return;
        const scheme = { name, keys: this.grades.filter(g => this.selected[g.key]).map(g => g.key), canonical: true };
        const schemes = [...this.data.schemes.filter(s => s.name !== name), scheme].slice(-20);
        try {
          await storage.set('schemes.' + this.mode, schemes);
          this.setData({ schemes });
          wx.showToast({ title: '已保存', icon: 'success' });
        } catch (error) { ui.error(error); }
      }
    });
  },
  useScheme(e) {
    const { keys, canonical } = this.data.schemes[Number(e.currentTarget.dataset.i)];
    const included = new Set(keys);
    this.selected = Object.fromEntries(this.grades.map(g => [g.key, included.has(canonical ? g.key : g.oldKey || g.key)]));
    this.setData({ template: 'custom' });
    return this.select();
  },
  importFile() {
    const mode = this.mode;
    wx.chooseMessageFile({
      count: 1, type: 'file', extension: ['csv', 'xls', 'xlsx'],
      success: ({ tempFiles: [file] }) => {
        if (file.size > 5 * 1024 * 1024) return ui.error(new Error('成绩单不能超过 5 MB'));
        wx.getFileSystemManager().readFile({
          filePath: file.path,
          success: async ({ data }) => {
            try {
              const imported = importGrades(file.name || file.path, new Uint8Array(data));
              await storage.set('import.' + mode, imported);
              if (this.mode === mode) this.presentImport(imported);
            } catch (error) { ui.error(error); }
          },
          fail: () => ui.error(new Error('读取文件失败'))
        });
      }
    });
  },
  presentImport(imported) {
    this.grades = fromV1(imported.grades || imported);
    this.selected = selection(this.grades);
    this.setData({
      source: 'import', importedAvailable: true, template: 'comprehensive', search: '',
      importNote: (imported.notes || []).join(' ')
    });
    this.setTerms();
    this.render();
  },
  async showImport() {
    try { this.presentImport(await storage.get('import.' + this.mode)); }
    catch (error) { ui.error(error); }
  },
  async school() {
    try {
      this.selected = selection(this.schoolGrades, await storage.get('selection.' + this.mode));
      this.grades = this.schoolGrades;
      this.setData({ source: 'school', template: 'custom', search: '', importNote: '' });
      this.setTerms();
      this.render();
    } catch (error) { ui.error(error); }
  }
});
