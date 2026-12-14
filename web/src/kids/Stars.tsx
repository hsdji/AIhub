import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { kidsApi, type StarData, type StarRewardItem } from './api';
import { KidsHead, Sheet, Toast, useKidsBody } from './ui';

const TYPE_LABEL: Record<string, string> = {
  practice: '练习答对',
  dictation: '听写写对',
  mistake: '复习错题',
};

const STATUS_LABEL: Record<string, string> = {
  pending: '等家长兑现',
  done: '家长已兑现',
  rejected: '家长退回了星星',
};

const STATUS_ICON: Record<string, string> = {
  pending: '⏳',
  done: '✅',
  rejected: '↩️',
};

export default function Stars() {
  useKidsBody();
  const { childId = '' } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<StarData | null>(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [picked, setPicked] = useState<StarRewardItem | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    kidsApi
      .stars(childId)
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : '加载星星失败'));
  }, [childId]);

  const flash = (text: string) => {
    setToast(text);
    window.setTimeout(() => setToast(''), 2400);
  };

  const openRedeem = (reward: StarRewardItem) => {
    setPicked(reward);
    setNote('');
  };

  const confirmRedeem = async () => {
    if (!picked || busy) return;
    if (picked.key === 'wish' && !note.trim()) {
      flash('心愿卡要写一句心愿再兑换');
      return;
    }
    setBusy(true);
    try {
      const next = await kidsApi.redeemReward(childId, picked.key, note.trim());
      setData(next);
      setPicked(null);
      flash('兑换好啦，星星先扣掉，等家长兑现');
    } catch (err) {
      flash(err instanceof Error ? err.message : '兑换失败，再试一次');
    } finally {
      setBusy(false);
    }
  };

  const pendingLocked = Boolean(data && data.pendingCount >= data.maxPending);

  return (
    <div className="kd-root">
      <div className="kd-phone-wrap">
        <div className="kd-phone">
          <div className="kd-phone-body">
            <KidsHead title="我的星星" onBack={() => navigate(`/child/${childId}`)} />

            {error && <div className="kd-error">{error}</div>}

            {!data ? (
              <div className="kd-loading">正在数星星…</div>
            ) : (
              <>
                <div className="kd-star-hero">
                  <div className="num">{data.available}</div>
                  <div className="label">颗星星可以花</div>
                  <p>
                    一共攒了 {data.total} 颗，已经用掉 {data.spent} 颗。练习答对、听写写对都会继续攒。
                  </p>
                </div>

                <div className="kd-stat-row">
                  <div>
                    <b>{data.week}</b>
                    <span>本周得到</span>
                  </div>
                  <div>
                    <b>{data.pendingCount}</b>
                    <span>等家长兑现</span>
                  </div>
                  <div>
                    <b>{data.resolvedMistakes}</b>
                    <span>本周复习错题</span>
                  </div>
                </div>

                <div className="kd-group-head">
                  <h4>星星小铺</h4>
                  <span>想好换什么再点</span>
                </div>
                {pendingLocked && (
                  <div className="kd-shop-notice">
                    已经有 {data.pendingCount} 个奖励在等家长兑现，先等一等，兑现完再来换。
                  </div>
                )}
                <div className="kd-shop-grid">
                  {data.rewards.map((reward) => (
                    <div className="kd-shop-card" key={reward.key}>
                      <span className="ic">{reward.icon}</span>
                      <b>{reward.title}</b>
                      <small>{reward.desc}</small>
                      <span className="cost">{reward.cost} 颗星</span>
                      <button
                        disabled={!reward.affordable || pendingLocked}
                        onClick={() => openRedeem(reward)}
                      >
                        {reward.affordable ? '兑换' : `还差 ${reward.cost - data.available} 颗`}
                      </button>
                    </div>
                  ))}
                </div>
                <p className="kd-shop-tip">换好后家长会在「学习报告」里看到，兑现或退回都会写在下面的兑换记录里。</p>

                <div className="kd-group-head">
                  <h4>我的兑换</h4>
                  <span>最新 {Math.min(data.redemptions.length, 12)} 条</span>
                </div>
                {data.redemptions.length ? (
                  data.redemptions.map((item) => (
                    <div className="kd-activity" key={item.id}>
                      <span className="ic">{STATUS_ICON[item.status] || '⭐'}</span>
                      <div className="body">
                        <b>
                          {item.title}
                          {item.note ? `：${item.note}` : ''}
                        </b>
                        <small>
                          {STATUS_LABEL[item.status] || '处理中'} · {item.createdAt.slice(5, 16).replace('-', '/')}
                        </small>
                      </div>
                      <span className="star">{item.status === 'rejected' ? '已退回' : `−${item.cost}`}</span>
                    </div>
                  ))
                ) : (
                  <div className="kd-empty" style={{ marginTop: 8 }}>
                    <b>还没兑换过</b>
                    <p>攒够 20 颗星，就能换一张睡前故事券。</p>
                  </div>
                )}

                <div className="kd-group-head">
                  <h4>最近做的事</h4>
                  <span>最多 8 条</span>
                </div>
                {data.activities.length ? (
                  data.activities.map((item, index) => (
                    <div className="kd-activity" key={`${item.type}-${index}`}>
                      <span className="ic">{item.type === 'dictation' ? '🎧' : item.type === 'practice' ? '✏️' : '📕'}</span>
                      <div className="body">
                        <b>{item.title}</b>
                        <small>
                          {TYPE_LABEL[item.type] || '学习'} · {item.at.slice(5, 16).replace('-', '/')}
                        </small>
                      </div>
                      <span className="star">＋{item.count}</span>
                    </div>
                  ))
                ) : (
                  <div className="kd-empty" style={{ marginTop: 8 }}>
                    <b>还没有星星</b>
                    <p>去做一组错题练习，或者听写一小段，星星就来了。</p>
                  </div>
                )}

                <button
                  className="kd-btn sun block"
                  style={{ marginTop: 16 }}
                  onClick={() => navigate(`/child/${childId}/mistakes`)}
                >
                  去赚星星
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      <Sheet
        open={Boolean(picked)}
        title={picked ? `兑换「${picked.title}」` : '兑换'}
        onClose={() => {
          if (!busy) setPicked(null);
        }}
        footer={
          <button className="kd-btn sun block" disabled={busy} onClick={confirmRedeem}>
            {busy ? '兑换中…' : picked ? `用 ${picked.cost} 颗星兑换` : '兑换'}
          </button>
        }
      >
        {picked && (
          <div className="kd-redeem-sheet">
            <div className="kd-redeem-summary">
              <span className="ic">{picked.icon}</span>
              <div>
                <b>{picked.title}</b>
                <small>{picked.desc}</small>
              </div>
            </div>
            <div className="kd-redeem-balance">
              现在有 {data?.available ?? 0} 颗星星，兑换后还剩 {(data?.available ?? 0) - picked.cost} 颗
            </div>
            <div className="kd-field">
              <label>{picked.key === 'wish' ? '写下你的心愿（必填）' : '想对家长说的一句话（可不填）'}</label>
              <input
                className="kd-input"
                value={note}
                maxLength={60}
                placeholder={picked.key === 'wish' ? '比如：周末去公园野餐' : '比如：今晚想听恐龙的故事'}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
            <p className="kd-hint">兑换后星星先扣掉；家长退回的话，星星会自动还给你。</p>
          </div>
        )}
      </Sheet>

      <Toast text={toast} />
    </div>
  );
}
