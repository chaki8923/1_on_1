export const needs = [
  {
    label: '生存',
    plain: '安心・安定',
    items: [['safety', '安全・安定', 'リスクを抑え、見通しのある安定した環境で過ごしたい。'], ['health', '健康', '心身を大事にし、無理をせず健康に過ごしたい。']],
    observe: '進め方が見通せると動きやすいか。負担や不確実さを先に整理したい場面があるか。',
    intent: '見通しと支援を具体的に伝え、心配を言葉にできる余地をつくる。',
    ask: '目的・期限・判断に迷ったときの相談先を先に共有します。始める前に確認したいことはありますか？',
    meeting: 'いまの仕事で不安が残っている場面はどこですか？ 何が見えると安心して進められそうですか？',
    recognize: '先に確認項目を整理してくれたので、チームが迷わず進められました。',
  },
  {
    label: '愛・所属',
    plain: 'つながり',
    items: [['care', '愛', '大切な人を思いやり、自分も大切にされたい。'], ['belonging', '所属', '仲間とのつながりや、集団の中での居場所を持ちたい。']],
    observe: '一緒に考えることや、チームの中で自分の役割が分かることを大切にしているか。',
    intent: '仲間として尊重していることを伝え、相談相手や一緒に取り組む相手を明確にする。',
    ask: 'この部分で力を貸してほしいです。誰と一緒に進めるとやりやすいですか？',
    meeting: 'この仕事で、誰の力を借りられると話しやすいですか？ 私がつなげられる人はいますか？',
    recognize: '意見が出るまで待って声をかけてくれたおかげで、全員が議論に参加できました。',
  },
  {
    label: '力',
    plain: '達成・貢献',
    items: [['achievement', '達成', '目標を達成し、責任を果たして成果を残したい。'], ['recognition', '承認', '努力や実力を認められ、必要とされたい。'], ['contribution', '貢献', '誰かの力になり、周囲に貢献したい。'], ['competition', '競争', '競い合い、よりよい結果や順位を目指したい。']],
    observe: '成果が見えること、工夫を認められること、誰かの役に立つことのどれが本人の励みになるか。',
    intent: '本人が重視する成果や貢献を言葉にし、挑戦の機会と具体的なフィードバックを渡す。',
    ask: '今回はこの成果を目指したいです。どこなら自分の強みを使えそうですか？',
    meeting: '今回いちばん手応えがあったのはどこですか？ 次にどんなことに挑戦したいですか？',
    recognize: '調整を引き受けて論点を整理したことで、合意まで進められました。',
  },
  {
    label: '自由',
    plain: '選択・裁量',
    items: [['autonomy', '解放', '細かな指示や束縛を減らし、自分で進めたい。'], ['change', '変化', '決まったやり方だけに縛られず、変化を取り入れたい。'], ['identity', '自分らしさ', '自分なりの考えやこだわりを大切にしたい。']],
    observe: '進め方を任されること、自分で順番を決めること、やり方を工夫することに価値を感じているか。',
    intent: '目的と制約を共有し、進め方を本人が選べる範囲を具体的に伝える。',
    ask: '期限と満たしたい条件はこの二つです。進め方は任せたいので、最初の案を聞かせてください。',
    meeting: '自分で決められる範囲が広がるなら、まず何を変えてみたいですか？',
    recognize: '自分でやり方を組み替えてくれたおかげで、確認の手戻りが減りました。',
  },
  {
    label: '楽しみ',
    plain: '好奇心・学び',
    items: [['humor', 'ユーモア', '笑いや明るさを取り入れ、場を楽しくしたい。'], ['curiosity', '好奇心', '知らないことを調べたり、新しいことを試したりしたい。'], ['learning', '学習', '学んで知識やできることを増やし、成長したい。'], ['creativity', '創造性', '自分で考えたアイデアを形にしたい。']],
    observe: '新しいやり方を試すこと、学びがあること、アイデアを形にすることに手応えを感じているか。',
    intent: '小さな実験、学び、工夫を仕事に取り入れられる余地をつくる。',
    ask: 'この作業で、一つだけ新しいやり方を試すなら何が面白そうですか？',
    meeting: 'ここ最近、面白いと感じた工夫はありますか？ 次の仕事でどんな形なら試せそうですか？',
    recognize: '試した方法と分かったことを共有してくれたので、チームでも次に試せそうです。',
  },
];

export const ratingKeys = needs.flatMap(need => need.items.map(([key]) => key));

export function needScores(ratings = {}) {
  return needs.map(need => {
    const values = need.items.map(([key]) => ratings[key]).filter(value => Number.isInteger(value) && value >= 1 && value <= 5);
    return { ...need, count: values.length, value: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null };
  });
}

export function hasCompleteNeeds({ ratings, rated_on }) {
  return Boolean(rated_on) && ratingKeys.every(key => {
    const value = ratings?.[key];
    return Number.isInteger(value) && value >= 1 && value <= 5;
  });
}

export function assessNeeds(profile) {
  const scores = needScores(profile.ratings);
  if (!hasCompleteNeeds(profile)) return { scores, leaders: [] };
  const highest = Math.max(...scores.map(score => score.value));
  return { scores, leaders: scores.filter(score => score.value === highest) };
}
