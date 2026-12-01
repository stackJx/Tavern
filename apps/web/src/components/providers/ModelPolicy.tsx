import { useState } from 'react';
import { Field } from '../Field';
import { Input, Switch } from '../ui';

export function ModelPolicy({ exposed, allowed, models, change }: {
  exposed: boolean; allowed: string[]; models: string[]; change: (exposed: boolean, allowed: string[]) => void;
}) {
  const [filter, setFilter] = useState('');
  const list = [...new Set([...models, ...allowed].filter(Boolean))];
  return <div className="stack cloud-model-policy">
    <Switch label="允许玩家使用" checked={exposed} onChange={(enabled) => change(enabled, allowed)} />
    {exposed && <>
      <h3>开放给玩家的模型白名单</h3>
      {list.length ? <>
        {list.length > 12 && <Field label="搜索可选模型">{(id) => <Input id={id} value={filter} onChange={(e) => setFilter(e.target.value)} />}</Field>}
        <div className="cloud-model-options">{list.filter((model) => model.toLowerCase().includes(filter.trim().toLowerCase())).slice(0, 100).map((model) =>
          <label key={model} className="check-row"><input type="checkbox" checked={allowed.includes(model)}
            onChange={(e) => change(exposed, e.target.checked ? [...allowed, model] : allowed.filter((id) => model !== id))} />
          <span className="break-text">{model}</span></label>)}</div>
        <p className="muted text-sm">{allowed.length ? '已选 ' + allowed.length + ' 个模型。' : '未勾选时开放此接入的所有已配置模型。'}</p>
      </> : <p className="muted text-sm">请先配置默认模型或获取模型列表。</p>}
    </>}
  </div>;
}
