import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { greeting, kidsApi, type ChildSummary } from './api';
import { Avatar, PinPad, useKidsBody } from './ui';

export default function ChildHome() {
  useKidsBody();
  const { childId = '' } = useParams();
  const navigate = useNavigate();
  const [child, setChild] = useState<ChildSummary | null>(null);
  const [missing, setMissing] = useState(false);
  const [pinOpen, setPinOpen] = useState(false);

  useEffect(() => {
    kidsApi
      .children()
      .then((data) => {
        const found = data.items.find((item) => item.id === childId) || null;
        setChild(found);
        setMissing(!found);
      })
      .catch(() => setMissing(true));
  }, [childId]);

  useEffect(() => {
    if (missing) navigate('/', { replace: true });
  }, [missing, navigate]);

  if (!child) {
    return (
      <div className="kd-root">
        <div className="kd-loading">正在打开孩子空间…</div>
      </div>
    );
  }

  const leaveKidMode = () => {
    if (child.hasPin) setPinOpen(true);
    else navigate('/');
  };

  return (
    <div className="kd-root">
      <div className="kd-phone-wrap">
        <div className="kd-phone">
          <div className="kd-phone-body">
            <div className="kd-kid-hello" style={{ paddingTop: 16 }}>
              <Avatar name={child.name} avatar={child.avatar} color={child.color} size={56} />
              <div>
                <h2>
                  {child.name}，{greeting()}
                </h2>
                <p>
                  {child.readyCount > 0
                    ? `资料库里已经有 ${child.readyCount} 份材料可以帮我`
                    : '还没有学习资料，先请家长帮你放一些进来'}
                </p>
              </div>
            </div>

            <Link className="kd-btn soft" to={`/child/${child.id}/report`}>学习看板</Link>
            <div className="kd-tiles">
              <Link className="kd-tile kd-t-prac" to={`/child/${child.id}/question-bank`}>
                <span className="ic">📚</span>
                <span><b>学科题库</b><small>扩充、随机练习与组卷</small></span>
              </Link>
              <Link className="kd-tile kd-t-fix" to={`/child/${child.id}/ask?mode=photo`}>
                <span className="ic">📷</span>
                <span><b>拍照问问题</b><small>讲解原题，生成同类题</small></span>
              </Link>
              <Link className="kd-tile kd-t-fix" to={`/child/${child.id}/ask`} style={{ textDecoration: 'none' }}>
                <span className="ic">📷</span>
                <span>
                  <b>问作业</b>
                  <small>拍一拍，或者问我</small>
                </span>
              </Link>
              <Link className="kd-tile kd-t-prac" to={`/child/${child.id}/practice-center`} style={{ textDecoration: 'none' }}>
                <span className="ic">✏️</span>
                <span>
                  <b>今日练习</b>
                  <small>
                    {child.subjectCount > 0 ? `${child.subjectCount} 个学科 · 按进度出题` : '先请家长加一个学科'}
                  </small>
                </span>
              </Link>
              <Link className="kd-tile kd-t-mistake" to={`/child/${child.id}/mistakes`} style={{ textDecoration: 'none' }}>
                <span className="ic">📕</span>
                <span>
                  <b>错题练习</b>
                  <small>
                    {child.unresolvedMistakes > 0 ? `${child.unresolvedMistakes} 道待复习` : '把错题弄会'}
                  </small>
                </span>
              </Link>
              <Link className="kd-tile kd-t-dict" to={`/child/${child.id}/dictation`} style={{ textDecoration: 'none' }}>
                <span className="ic">🎧</span>
                <span>
                  <b>背一背·听写</b>
                  <small>{child.dictLists > 0 ? `${child.dictLists} 组词表` : '听音写字，自己对'}</small>
                </span>
              </Link>
              <Link
                className="kd-tile kd-t-star"
                to={`/child/${child.id}/stars`}
                style={{ textDecoration: 'none', minHeight: 104, flexDirection: 'row', alignItems: 'center', gap: 16, gridColumn: '1 / -1' }}
              >
                <span className="ic">⭐</span>
                <span>
                  <b>我的星星</b>
                  <small>{child.stars > 0 ? `${child.stars} 颗 · 可以换奖励` : '答对就能得星星'}</small>
                </span>
              </Link>
            </div>

            <div className="kd-task-card">
              <h4>今天先做点什么？</h4>
              <p>不会的题拍给我，我会先带你想一想，再一步步讲。听懂了就告诉我“明白了”。</p>
            </div>

            <div className="kd-lock-row">
              <Link to={`/child/${child.id}/library`}>资料库</Link>
              <button onClick={leaveKidMode}>🔒 家长锁 · 返回家长界面</button>
            </div>
          </div>
        </div>
      </div>

      <PinPad
        open={pinOpen}
        childId={child.id}
        verify={kidsApi.verifyPin}
        onCancel={() => setPinOpen(false)}
        onSuccess={() => {
          setPinOpen(false);
          navigate('/');
        }}
      />
    </div>
  );
}
