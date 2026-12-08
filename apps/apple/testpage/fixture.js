export const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAAAAABX3VL4AAAADklEQVR4nGNgYGD4/x8AAwMB/zKHA2oAAAAASUVORK5CYII=';
const start = new Date(Date.now() + 20 * 60_000);
const end = new Date(+start + 45 * 60_000);
export const snapshot = {
  v: 2, generatedAt: new Date().toISOString(), timezone: 'Asia/Shanghai', termStart: null,
  sessions: [{start: start.toISOString(), end: end.toISOString(), title: '模拟课程',
    place: '模拟教室', periods: [1, 2], week: 1, color: '#A85F4B'}],
  exams: [], strings: {}, theme: {light: {}, dark: {}},
};
