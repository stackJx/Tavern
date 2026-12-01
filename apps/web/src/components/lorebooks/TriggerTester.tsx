import { Play } from 'lucide-react';
import type { LoreTrace } from '@tavern/shared';
import { useState } from 'react';
import { lorebooksApi } from '../../api/lorebooks';
import { useAction } from '../../lib/actions';
import { Field } from '../Field';
import { Button, Textarea } from '../ui';
import { LoreDiagnostics } from './LoreDiagnostics';

export function TriggerTester({ id }: { id: string }) {
  const [input, setInput] = useState('');
  const [trace, setTrace] = useState<LoreTrace>();
  const { busy, run } = useAction();
  return <section className="stack">
    <form className="panel stack" onSubmit={(event) => {
      event.preventDefault();
      void run(async () => setTrace(await lorebooksApi.test(id, input.split(/\r?\n/).filter((line) => line.trim()))));
    }}>
      <Field label="模拟消息" hint="每行一条消息，按时间从旧到新填写。可以留空测试常驻条目。">{(id) => <Textarea id={id} rows={5} value={input}
        placeholder="你推开了书房的门。"
        onChange={(event) => setInput(event.target.value)} />}</Field>
      <div className="toolbar"><Button variant="primary" type="submit" loading={busy}><Play />运行触发测试</Button></div>
    </form>
    {trace && <LoreDiagnostics trace={trace} />}
  </section>;
}
