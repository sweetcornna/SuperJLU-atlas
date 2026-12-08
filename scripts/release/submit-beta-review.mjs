import { createAscClient, resource } from './asc.mjs';

const [confirm, buildId] = process.argv.slice(2);
if (confirm !== '--submit' || !buildId) {
  console.error('人工确认后执行：node scripts/release/submit-beta-review.mjs --submit <App Store Connect 构建 ID>');
  process.exitCode = 2;
} else {
  const request = createAscClient();
  const { data } = await request('/v1/betaAppReviewSubmissions', {
    method: 'POST',
    body: {
      data: {
        type: 'betaAppReviewSubmissions',
        relationships: { build: { data: resource('builds', buildId) } },
      },
    },
  });
  console.log(`已提交 Beta 审核 ${data.id}，状态 ${data.attributes.betaReviewState}`);
}
