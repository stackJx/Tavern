import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, ChevronDown, GripVertical, Plus, Trash2 } from 'lucide-react';
import type { PromptBlock } from '@tavern/shared';
import { useState } from 'react';
import { optionsFrom, roleLabels } from '../../lib/options';
import { Field } from '../Field';
import { Badge, Button, Input, Select, Switch, Textarea, Tooltip } from '../ui';

function BlockRow({ block, index, count, edit, move, remove }: {
  block: PromptBlock; index: number; count: number; edit: (fields: Partial<PromptBlock>) => void; move: (delta: number) => void; remove: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { setNodeRef, setActivatorNodeRef, listeners, attributes, transform, transition, isDragging } = useSortable({ id: block.id });
  const custom = block.identifier === 'custom';
  return <article ref={setNodeRef} className={'panel prompt-block' + (isDragging ? ' dragging' : '')}
    style={{ transform: CSS.Transform.toString(transform), transition }}>
    <div className="block-row">
      <Button className="drag-handle" aria-label={'拖动 ' + block.name} variant="ghost" size="icon" ref={setActivatorNodeRef}
        {...attributes} {...listeners}><GripVertical /></Button>
      <button type="button" className="block-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <span className="block-title">{block.name}</span>
        <span className="toolbar">{custom && <Badge variant="accent">自定义</Badge>}<Badge>{roleLabels[block.role]}</Badge></span>
        <ChevronDown size={15} className={expanded ? 'rotate-180' : ''} />
      </button>
      <div className="block-row-actions">
        <Switch label={'启用 ' + block.name} checked={block.enabled} onChange={(enabled) => edit({ enabled })} />
        <Tooltip label="上移"><Button size="icon" variant="ghost" aria-label={'上移 ' + block.name} disabled={index === 0} onClick={() => move(-1)}><ArrowUp /></Button></Tooltip>
        <Tooltip label="下移"><Button size="icon" variant="ghost" aria-label={'下移 ' + block.name} disabled={index === count - 1} onClick={() => move(1)}><ArrowDown /></Button></Tooltip>
      </div>
    </div>
    {expanded && <div className="block-fields stack">
      <div className="field-grid single-phone">
        <Field label="块名称">{(id) => <Input id={id} required value={block.name} onChange={(event) => edit({ name: event.target.value })} />}</Field>
        <Field label="Role">{(id) => <Select id={id} label="Role" value={block.role} options={optionsFrom(roleLabels)} onChange={(role) => edit({ role })} />}</Field>
      </div>
      <Field label="正文模板" hint={custom ? '支持 {{char}}、{{user}} 等宏。' : '槽位正文可留空，也可用 {{content}} 插入原始内容。'}>
        {(id) => <Textarea id={id} value={block.content} onChange={(event) => edit({ content: event.target.value })} />}
      </Field>
      {custom && <div className="field-grid">
        <Field label="注入方式">{(id) => <Select id={id} label="注入方式" value={block.injection_position ?? 'relative'} options={[
          { value: 'relative', label: '按排列顺序' }, { value: 'at_depth', label: '按聊天深度' },
        ]} onChange={(injection_position) => edit({ injection_position })} />}</Field>
        {block.injection_position === 'at_depth' && <Field label="注入深度">{(id) => <Input id={id} type="number" min={0}
          value={block.injection_depth ?? 0} onChange={(event) => edit({ injection_depth: Number(event.target.value) })} />}</Field>}
      </div>}
      {custom && <Button variant="ghost" className="justify-self-start" onClick={remove}><Trash2 />移除自定义块</Button>}
    </div>}
  </article>;
}

function blockId() {
  // getRandomValues is also available over local-network HTTP.
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return 'custom-' + Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function BlockListEditor({ blocks, onChange }: { blocks: PromptBlock[]; onChange: (blocks: PromptBlock[]) => void }) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 7 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates, scrollBehavior: 'auto' }));
  const [announcement, setAnnouncement] = useState('');
  const move = (old: number, next: number) => {
    if (old < 0 || next < 0 || next >= blocks.length || old === next) return;
    onChange(arrayMove(blocks, old, next));
    setAnnouncement(`${blocks[old].name}移到第 ${next + 1} 位`);
  };
  return <div className="stack">
    <div className="panel-title"><h2>Prompt 块</h2><p>按发送顺序排列，可以拖动，也可以用上下移按钮。</p></div>
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={({ active, over }) => {
      if (over) move(blocks.findIndex(({ id }) => id === active.id), blocks.findIndex(({ id }) => id === over.id));
    }} accessibility={{
      screenReaderInstructions: { draggable: '按空格键开始拖动；使用方向键移动；再次按空格放置，按 Escape 取消。' },
    }}>
      <SortableContext items={blocks.map(({ id }) => id)} strategy={verticalListSortingStrategy}>
        <div className="stack block-list">{blocks.map((block, index) => <BlockRow key={block.id} block={block} index={index} count={blocks.length}
          edit={(fields) => onChange(blocks.map((entry) => entry.id === block.id ? { ...entry, ...fields } : entry))}
          move={(delta) => move(index, index + delta)} remove={() => onChange(blocks.filter(({ id }) => id !== block.id))} />)}</div>
      </SortableContext>
    </DndContext>
    <span className="sr-only" role="status">{announcement}</span>
    <Button className="justify-self-start" onClick={() => onChange([...blocks, {
      id: blockId(), identifier: 'custom', name: '自定义块', role: 'system', content: '', enabled: true, injection_position: 'relative',
    }])}><Plus />添加自定义块</Button>
  </div>;
}
