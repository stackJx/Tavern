import type {
  DiagnosticEvent,
  DiagnosticEventDetail,
  DiagnosticLevel,
  DiagnosticsListResponse,
  TelemetryEndpointSummary,
  TelemetryKind,
  TelemetrySummary,
} from '@tavern/shared';
import {
  Activity,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FlaskConical,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { diagnosticsApi } from '../../api/diagnostics';
import { copyText, useAction } from '../../lib/actions';
import { notifyDiagnosticsChanged } from '../../lib/diagnostics';
import { ViewHeading } from '../ViewHeading';
import {
  Badge,
  Button,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Input,
  Select,
  Skeleton,
  Switch,
  Tabs,
  buttonClass,
} from '../ui';
import type { Confirm, Option } from '../ui';

type LevelFilter = 'all' | DiagnosticLevel;
type SourceFilter = 'all' | 'server' | 'client';
type WindowOption = '1' | '24' | '168';
type EndpointSortKey = 'p95Ms' | 'errorRate' | 'count';

const WINDOW_OPTIONS: readonly Option<WindowOption>[] = [
  { value: '1', label: '近 1 小时' },
  { value: '24', label: '近 24 小时' },
  { value: '168', label: '近 7 天' },
];

const LEVEL_OPTIONS: readonly Option<LevelFilter>[] = [
  { value: 'all', label: '全部级别' },
  { value: 'fatal', label: 'Fatal' },
  { value: 'error', label: 'Error' },
  { value: 'warn', label: 'Warn' },
];

const SOURCE_OPTIONS: readonly Option<SourceFilter>[] = [
  { value: 'all', label: '全部来源' },
  { value: 'server', label: '仅后端' },
  { value: 'client', label: '仅前端' },
];

const KIND_LABELS: Record<TelemetryKind, string> = {
  api_request: 'API 请求',
  sse_stream: 'SSE 流',
  llm_upstream: 'LLM 上游',
  image_gen: '生图服务',
  web_vital: 'Web Vital',
  client_action: '前端动作',
};

const SOURCE_LABELS: Record<string, string> = {
  server_http: '后端 HTTP',
  server_sse: '后端 SSE',
  server_process: '后端进程',
  server_background: '后台任务',
  server_upstream: '上游调用',
  client_render: '前端渲染',
  client_runtime: '前端运行时',
  client_promise: '前端异步',
  client_api: '前端 API',
  client_sse: '前端 SSE',
};

function formatClock(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function levelVariant(level: DiagnosticLevel) {
  return level === 'warn' ? 'warning' : 'danger';
}

function sourceVariant(source: string) {
  return source.startsWith('server_') ? 'info' : 'accent';
}

function formatVitalValue(name: string, value: number): string {
  if (name.toUpperCase() === 'CLS') return value.toFixed(3);
  return `${Math.round(value)} ms`;
}

function hasKeys(record: Record<string, unknown> | undefined): boolean {
  return Boolean(record && Object.keys(record).length > 0);
}

function EventDetailDialog({
  eventId,
  hours,
  onClose,
  onToggleResolved,
}: {
  eventId?: string;
  hours: number;
  onClose: () => void;
  onToggleResolved: (event: DiagnosticEvent) => Promise<void>;
}) {
  const [detail, setDetail] = useState<DiagnosticEventDetail>();
  const [loading, setLoading] = useState(false);
  const { run, busy } = useAction();

  useEffect(() => {
    if (!eventId) {
      setDetail(undefined);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void diagnosticsApi.getEvent(eventId)
      .then((result) => {
        if (!cancelled) setDetail(result);
      })
      .catch((error) => {
        if (!cancelled) {
          setDetail(undefined);
          toast.error(error instanceof Error ? error.message : '加载异常详情失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [eventId]);

  const current = detail?.event;

  return (
    <Dialog
      open={Boolean(eventId)}
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={current ? (current.code || '异常事件详情') : '异常事件详情'}
      description={current ? `${SOURCE_LABELS[current.source] ?? current.source} · ${formatClock(current.created_at)}` : undefined}
      className="diag-detail-dialog"
      footer={current && (
        <>
          <Button
            variant="secondary"
            loading={busy}
            onClick={() => void run(async () => {
              await onToggleResolved(current);
              setDetail((prev) => prev ? { ...prev, event: { ...prev.event, resolved: !prev.event.resolved } } : prev);
            })}
          >
            {current.resolved ? <RotateCcw aria-hidden="true" /> : <Check aria-hidden="true" />}
            <span>{current.resolved ? '重新打开' : '标记已解决'}</span>
          </Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() => void run(async () => {
              const bundle = await diagnosticsApi.aiBundle({ eventId: current.id, hours });
              await copyText(bundle.markdown);
            }, '已复制该异常的 AI 调试包')}
          >
            <Copy aria-hidden="true" />
            <span>复制本条给 AI</span>
          </Button>
        </>
      )}
    >
      {loading ? <Skeleton lines={6} /> : !current ? (
        <p className="muted">未找到该异常事件详情。</p>
      ) : (
        <div className="stack">
          <div className="toolbar">
            <Badge variant={levelVariant(current.level)}>{current.level.toUpperCase()}</Badge>
            <Badge variant={sourceVariant(current.source)}>{SOURCE_LABELS[current.source] ?? current.source}</Badge>
            {current.code && <Badge className="mono">{current.code}</Badge>}
            <Badge variant={current.resolved ? 'success' : 'warning'}>
              {current.resolved ? '已解决' : '未解决'}
            </Badge>
            {current.request_id && <Badge className="mono">req: {current.request_id}</Badge>}
          </div>

          <div className="panel stack">
            <strong className="break-text">{current.message}</strong>
            <div className="diag-meta-line mono muted">
              {current.method && <span>{current.method}</span>}
              {current.route && <span>{current.route}</span>}
              {current.status_code !== null && <span>HTTP {current.status_code}</span>}
              {current.duration_ms !== null && <span>{current.duration_ms} ms</span>}
              <span>role: {current.user_role}</span>
              <span>fp: {current.fingerprint}</span>
            </div>
          </div>

          {current.stack && (
            <section className="stack">
              <h3>脱敏堆栈</h3>
              <pre className="diag-stack mono">{current.stack}</pre>
            </section>
          )}

          {(detail.correlatedEvents.length > 0 || detail.correlatedMetrics.length > 0) && (
            <section className="stack">
              <h3>同 Request ID 关联链路 ({current.request_id})</h3>
              <div className="diag-correlated-grid">
                <div className="panel stack">
                  <h4>关联异常 ({detail.correlatedEvents.length})</h4>
                  {detail.correlatedEvents.length === 0 ? (
                    <p className="muted text-sm">无其它同 Request ID 异常。</p>
                  ) : (
                    <div className="stack">
                      {detail.correlatedEvents.map((related) => (
                        <article key={related.id} className="diag-correlated-item">
                          <div className="toolbar">
                            <Badge variant={levelVariant(related.level)}>{related.level}</Badge>
                            <Badge variant={sourceVariant(related.source)}>
                              {SOURCE_LABELS[related.source] ?? related.source}
                            </Badge>
                            {related.code && <span className="mono text-sm">{related.code}</span>}
                          </div>
                          <p className="break-text text-sm">{related.message}</p>
                          {related.stack && <pre className="diag-stack diag-stack-sm mono">{related.stack}</pre>}
                        </article>
                      ))}
                    </div>
                  )}
                </div>

                <div className="panel stack">
                  <h4>关联性能指标 ({detail.correlatedMetrics.length})</h4>
                  {detail.correlatedMetrics.length === 0 ? (
                    <p className="muted text-sm">无关联耗时记录。</p>
                  ) : (
                    <div className="stack">
                      {detail.correlatedMetrics.map((metric) => (
                        <div key={metric.id} className="diag-correlated-item">
                          <div className="toolbar">
                            <Badge>{KIND_LABELS[metric.kind] ?? metric.kind}</Badge>
                            <Badge variant={metric.ok ? 'success' : 'danger'}>
                              {metric.status_code ?? (metric.ok ? 'OK' : 'ERR')}
                            </Badge>
                            <span className="mono text-sm">{metric.duration_ms} ms</span>
                            {metric.ttfb_ms !== null && (
                              <span className="mono muted text-sm">TTFB {metric.ttfb_ms} ms</span>
                            )}
                          </div>
                          <div className="mono text-sm break-text">{metric.name}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </section>
          )}

          <section className="stack">
            <h3>操作面包屑时间轴 ({current.breadcrumbs.length})</h3>
            {current.breadcrumbs.length === 0 ? (
              <p className="muted text-sm">此事件未附带前端操作面包屑。</p>
            ) : (
              <ol className="diag-breadcrumbs">
                {current.breadcrumbs.map((crumb, index) => (
                  <li key={`${crumb.ts}-${index}`} className="diag-breadcrumb-item">
                    <span className="diag-breadcrumb-index mono">{index + 1}</span>
                    <div className="diag-breadcrumb-body">
                      <div className="toolbar">
                        <Badge>{crumb.type}</Badge>
                        <span className="mono muted text-sm">{formatClock(crumb.ts)}</span>
                        {crumb.status !== undefined && (
                          <Badge variant={crumb.status >= 400 || crumb.status === 0 ? 'danger' : 'success'}>
                            {crumb.status}
                          </Badge>
                        )}
                        {crumb.duration_ms !== undefined && (
                          <span className="mono muted text-sm">{crumb.duration_ms} ms</span>
                        )}
                      </div>
                      <div className="break-text text-sm">{crumb.label}</div>
                      {crumb.detail && <div className="muted break-text text-sm">{crumb.detail}</div>}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>

          {(hasKeys(current.context) || hasKeys(current.client_meta)) && (
            <section className="stack">
              <h3>上下文与环境快照</h3>
              <pre className="diag-stack diag-stack-sm mono">
                {JSON.stringify(
                  {
                    ...(hasKeys(current.context) ? { context: current.context } : {}),
                    ...(hasKeys(current.client_meta) ? { client_meta: current.client_meta } : {}),
                  },
                  null,
                  2,
                )}
              </pre>
            </section>
          )}
        </div>
      )}
    </Dialog>
  );
}

function EventsTab({
  eventsData,
  loading,
  levelFilter,
  onLevelChange,
  sourceFilter,
  onSourceChange,
  openOnly,
  onOpenOnlyChange,
  searchQuery,
  onSearchChange,
  onRefresh,
  onSelectEvent,
  onToggleResolved,
}: {
  eventsData?: DiagnosticsListResponse;
  loading: boolean;
  levelFilter: LevelFilter;
  onLevelChange: (value: LevelFilter) => void;
  sourceFilter: SourceFilter;
  onSourceChange: (value: SourceFilter) => void;
  openOnly: boolean;
  onOpenOnlyChange: (value: boolean) => void;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  onRefresh: () => void;
  onSelectEvent: (id: string) => void;
  onToggleResolved: (event: DiagnosticEvent) => Promise<void>;
}) {
  const [busyId, setBusyId] = useState<string>();

  const filteredItems = useMemo(() => {
    const items = eventsData?.items ?? [];
    if (sourceFilter === 'all') return items;
    const prefix = sourceFilter === 'server' ? 'server_' : 'client_';
    return items.filter((item) => item.source.startsWith(prefix));
  }, [eventsData, sourceFilter]);

  return (
    <div className="stack">
      <div className="panel diag-filters">
        <div className="diag-filter-controls">
          <Select label="级别筛选" value={levelFilter} onChange={onLevelChange} options={LEVEL_OPTIONS} />
          <Select label="来源筛选" value={sourceFilter} onChange={onSourceChange} options={SOURCE_OPTIONS} />
          <Switch label="仅看未解决" checked={openOnly} onChange={onOpenOnlyChange} />
        </div>
        <div className="diag-filter-search">
          <div className="search-field">
            <Search size={16} aria-hidden="true" />
            <Input
              aria-label="搜索 Request ID、错误码或关键词"
              placeholder="搜索 Request ID、错误码或关键词..."
              value={searchQuery}
              onChange={(event) => onSearchChange(event.target.value)}
            />
            {searchQuery && (
              <Button size="icon" variant="ghost" aria-label="清空搜索" onClick={() => onSearchChange('')}>
                <X size={16} />
              </Button>
            )}
          </div>
          <Button variant="secondary" onClick={onRefresh} loading={loading}>
            <RefreshCw aria-hidden="true" />
            <span>刷新</span>
          </Button>
        </div>
      </div>

      {!eventsData && loading ? (
        <Skeleton lines={5} />
      ) : filteredItems.length === 0 ? (
        <EmptyState
          icon={<CheckCircle2 />}
          title="暂无匹配的异常记录"
          description="系统运行平稳，或可放宽筛选条件后重新检查。"
        />
      ) : (
        <div className="stack">
          {filteredItems.map((item) => (
            <article key={item.id} className="panel diag-event-card">
              <div className="diag-event-head">
                <div className="toolbar">
                  <Badge variant={levelVariant(item.level)}>{item.level.toUpperCase()}</Badge>
                  <Badge variant={sourceVariant(item.source)}>
                    {SOURCE_LABELS[item.source] ?? item.source}
                  </Badge>
                  {item.code && <Badge className="mono">{item.code}</Badge>}
                  <Badge variant={item.resolved ? 'success' : 'warning'}>
                    {item.resolved ? '已解决' : '未解决'}
                  </Badge>
                </div>
                <time className="muted mono text-sm">{formatClock(item.created_at)}</time>
              </div>

              <p className="diag-event-message break-text">{item.message}</p>

              <div className="diag-event-foot">
                <div className="diag-meta-line mono muted">
                  {item.request_id && <span>req: {item.request_id}</span>}
                  {item.method && item.route && <span>{item.method} {item.route}</span>}
                  {!item.method && item.route && <span>{item.route}</span>}
                  {item.status_code !== null && <span>HTTP {item.status_code}</span>}
                  {item.duration_ms !== null && <span>{item.duration_ms} ms</span>}
                </div>
                <div className="toolbar">
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={busyId === item.id}
                    onClick={() => {
                      setBusyId(item.id);
                      void onToggleResolved(item).finally(() => setBusyId(undefined));
                    }}
                  >
                    {item.resolved ? <RotateCcw aria-hidden="true" /> : <Check aria-hidden="true" />}
                    <span>{item.resolved ? '重新打开' : '标记已解决'}</span>
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => onSelectEvent(item.id)}>
                    查看详情
                  </Button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

function TelemetryTab({ summary, loading }: { summary?: TelemetrySummary; loading: boolean }) {
  const [sortBy, setSortBy] = useState<EndpointSortKey>('p95Ms');

  const sortedEndpoints = useMemo(() => {
    const list = [...(summary?.endpoints ?? [])];
    list.sort((a: TelemetryEndpointSummary, b: TelemetryEndpointSummary) => {
      if (sortBy === 'errorRate') return b.errorRate - a.errorRate || b.errorCount - a.errorCount || b.p95Ms - a.p95Ms;
      if (sortBy === 'count') return b.count - a.count || b.p95Ms - a.p95Ms;
      return b.p95Ms - a.p95Ms || b.errorRate - a.errorRate || b.count - a.count;
    });
    return list;
  }, [summary, sortBy]);

  if (!summary && loading) return <Skeleton lines={6} />;
  if (!summary) {
    return (
      <EmptyState
        icon={<Activity />}
        title="暂无性能埋点数据"
        description="发起对话或浏览页面后，系统会自动收集接口耗时、SSE 首字延迟与 Web Vitals。"
      />
    );
  }

  const { totals, webVitals, slowest } = summary;
  const vitalEntries = Object.entries(webVitals);

  return (
    <div className="stack">
      <div className="diag-kpi-grid">
        <article className="panel diag-kpi-card">
          <span className="muted">总请求数</span>
          <strong className="mono">{totals.requests.toLocaleString()}</strong>
          <small className="muted">统计窗口 {summary.windowHours} 小时</small>
        </article>
        <article className="panel diag-kpi-card">
          <span className="muted">请求错误率</span>
          <strong className="mono">{(totals.errorRate * 100).toFixed(1)}%</strong>
          <small className="muted">{totals.errors} 次失败请求</small>
        </article>
        <article className="panel diag-kpi-card">
          <span className="muted">接口 P95 延迟</span>
          <strong className="mono">{totals.p95Ms} ms</strong>
          <small className="muted">P50 {totals.p50Ms} ms · 平均 {totals.avgMs} ms</small>
        </article>
        <article className="panel diag-kpi-card">
          <span className="muted">慢请求数量</span>
          <strong className="mono">{totals.slowRequests}</strong>
          <small className="muted">超过慢请求阈值</small>
        </article>
        <article className="panel diag-kpi-card">
          <span className="muted">SSE 首字延迟</span>
          <strong className="mono">{totals.sseAvgTtfbMs} ms</strong>
          <small className="muted">平均 · P95 {totals.sseP95TtfbMs} ms</small>
        </article>
      </div>

      <section className="panel stack">
        <div className="diag-section-head">
          <div>
            <h2>接口与流性能明细</h2>
            <p className="panel-subtitle">按归一化路由聚合统计 P50 / P95 / 最大耗时与错误率</p>
          </div>
          <div className="toolbar" role="group" aria-label="端点排序方式">
            <Button
              size="sm"
              variant={sortBy === 'p95Ms' ? 'primary' : 'secondary'}
              aria-pressed={sortBy === 'p95Ms'}
              onClick={() => setSortBy('p95Ms')}
            >
              按 P95
            </Button>
            <Button
              size="sm"
              variant={sortBy === 'errorRate' ? 'primary' : 'secondary'}
              aria-pressed={sortBy === 'errorRate'}
              onClick={() => setSortBy('errorRate')}
            >
              按错误率
            </Button>
            <Button
              size="sm"
              variant={sortBy === 'count' ? 'primary' : 'secondary'}
              aria-pressed={sortBy === 'count'}
              onClick={() => setSortBy('count')}
            >
              按调用量
            </Button>
          </div>
        </div>

        {sortedEndpoints.length === 0 ? (
          <p className="muted text-sm">当前时间窗口内暂无接口调用记录。</p>
        ) : (
          <div className="table-scroll">
            <table className="diag-table diag-performance-table">
              <thead>
                <tr>
                  <th>接口 / 指标名</th>
                  <th>类别</th>
                  <th>调用量</th>
                  <th>错误率</th>
                  <th>P50</th>
                  <th>P95</th>
                  <th>最大耗时</th>
                </tr>
              </thead>
              <tbody>
                {sortedEndpoints.map((row) => (
                  <tr key={`${row.kind}-${row.name}`}>
                    <td className="mono break-text">{row.name}</td>
                    <td><Badge>{KIND_LABELS[row.kind] ?? row.kind}</Badge></td>
                    <td className="mono">{row.count}</td>
                    <td className="mono">
                      <Badge variant={row.errorRate > 0 ? 'danger' : 'success'}>
                        {(row.errorRate * 100).toFixed(1)}% ({row.errorCount})
                      </Badge>
                    </td>
                    <td className="mono">{row.p50Ms} ms</td>
                    <td className="mono">{row.p95Ms} ms</td>
                    <td className="mono">{row.maxMs} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel stack">
        <div>
          <h2>前端 Web Vitals</h2>
          <p className="panel-subtitle">通过浏览器原生 PerformanceObserver 采集 LCP、CLS 与长任务</p>
        </div>
        {vitalEntries.length === 0 ? (
          <p className="muted text-sm">暂无 Web Vitals 样本，浏览或切换页面后会自动上报。</p>
        ) : (
          <div className="diag-vitals-grid">
            {vitalEntries.map(([name, vital]) => (
              <article key={name} className="diag-vital-card">
                <div className="toolbar">
                  <strong>{name}</strong>
                  <Badge>{vital.count} 样本</Badge>
                </div>
                <div className="diag-vital-values mono">
                  <span>P75: {formatVitalValue(name, vital.p75)}</span>
                  <span className="muted">Max: {formatVitalValue(name, vital.max)}</span>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="panel stack">
        <div>
          <h2>慢请求 Top 20</h2>
          <p className="panel-subtitle">当前窗口内耗时最长的后端或流式调用明细</p>
        </div>
        {slowest.length === 0 ? (
          <p className="muted text-sm">暂无耗时记录。</p>
        ) : (
          <div className="stack">
            {slowest.map((metric) => (
              <div key={metric.id} className="diag-slow-row">
                <div className="diag-slow-main">
                  <div className="toolbar">
                    <Badge>{KIND_LABELS[metric.kind] ?? metric.kind}</Badge>
                    <Badge variant={metric.ok ? 'success' : 'danger'}>
                      {metric.status_code ?? (metric.ok ? 'OK' : 'ERR')}
                    </Badge>
                    <strong className="mono">{metric.duration_ms} ms</strong>
                    {metric.ttfb_ms !== null && (
                      <span className="mono muted text-sm">TTFB {metric.ttfb_ms} ms</span>
                    )}
                  </div>
                  <div className="mono break-text text-sm">{metric.name}</div>
                </div>
                <div className="diag-slow-meta mono muted text-sm">
                  {metric.request_id && <span>req: {metric.request_id}</span>}
                  <span>{formatClock(metric.created_at)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export default function DiagnosticsView(_props: { id?: string }) {
  const [windowOption, setWindowOption] = useState<WindowOption>('24');
  const [tab, setTab] = useState('events');
  const [levelFilter, setLevelFilter] = useState<LevelFilter>('all');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [openOnly, setOpenOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [eventsData, setEventsData] = useState<DiagnosticsListResponse>();
  const [telemetryData, setTelemetryData] = useState<TelemetrySummary>();
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [loadingTelemetry, setLoadingTelemetry] = useState(false);
  const [selectedEventId, setSelectedEventId] = useState<string>();
  const [confirmClear, setConfirmClear] = useState<Confirm>();
  const action = useAction();

  const hours = Number(windowOption);

  const loadEvents = useCallback(async () => {
    setLoadingEvents(true);
    try {
      const response = await diagnosticsApi.listEvents({
        level: levelFilter === 'all' ? undefined : levelFilter,
        resolved: openOnly ? 'open' : 'all',
        q: searchQuery.trim() || undefined,
        limit: 100,
        offset: 0,
      });
      setEventsData(response);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '加载异常日志失败');
    } finally {
      setLoadingEvents(false);
    }
  }, [levelFilter, openOnly, searchQuery]);

  const loadTelemetry = useCallback(async () => {
    setLoadingTelemetry(true);
    try {
      const response = await diagnosticsApi.telemetry(hours);
      setTelemetryData(response);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '加载性能指标失败');
    } finally {
      setLoadingTelemetry(false);
    }
  }, [hours]);

  const reloadAll = useCallback(async () => {
    await Promise.all([loadEvents(), loadTelemetry()]);
  }, [loadEvents, loadTelemetry]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  useEffect(() => {
    void loadTelemetry();
  }, [loadTelemetry]);

  const handleToggleResolved = async (event: DiagnosticEvent) => {
    const updated = await diagnosticsApi.resolveEvent(event.id, !event.resolved);
    setEventsData((prev) => {
      if (!prev) return prev;
      const delta = updated.resolved === event.resolved ? 0 : (updated.resolved ? -1 : 1);
      const nextItems = openOnly && updated.resolved
        ? prev.items.filter((item) => item.id !== updated.id)
        : prev.items.map((item) => (item.id === updated.id ? updated : item));
      return {
        ...prev,
        openCount: Math.max(0, prev.openCount + delta),
        items: nextItems,
      };
    });
    notifyDiagnosticsChanged();
    toast.success(updated.resolved ? '已标记为已解决' : '已重新打开');
  };

  const openCount = eventsData?.openCount ?? 0;

  return (
    <div className="view-scroll">
      <div className="view-container diag-workspace">
        <ViewHeading
          title="诊断与性能"
          description="聚合前后端异常堆栈、同 Request ID 链路、操作面包屑、接口延迟与 Web Vitals。"
          actions={
            <div className="diag-toolbar">
              <div className="diag-window-select">
                <Select
                  label="统计时间窗口"
                  value={windowOption}
                  onChange={setWindowOption}
                  options={WINDOW_OPTIONS}
                />
              </div>
              <Button
                variant="primary"
                loading={action.busy}
                onClick={() => void action.run(async () => {
                  const bundle = await diagnosticsApi.aiBundle({ hours });
                  await copyText(bundle.markdown);
                }, '已复制 AI 调试包')}
              >
                <Copy aria-hidden="true" />
                <span>复制 AI 调试包</span>
              </Button>
              <a
                className={buttonClass({ variant: 'secondary' })}
                href={diagnosticsApi.bundleDownloadUrl({ hours })}
                download="tavern-ai-debug-bundle.md"
              >
                <Download aria-hidden="true" />
                <span>导出 .md</span>
              </a>
              <Button
                variant="secondary"
                loading={action.busy}
                onClick={() => void action.run(async () => {
                  await diagnosticsApi.triggerTestError();
                  await reloadAll();
                  notifyDiagnosticsChanged();
                }, '已生成测试异常与指标')}
              >
                <FlaskConical aria-hidden="true" />
                <span>生成测试错误</span>
              </Button>
              <Button
                variant="danger"
                disabled={action.busy}
                onClick={() => setConfirmClear({
                  title: '清空所有诊断日志？',
                  description: '将删除全部异常事件、性能埋点以及本地 JSONL 日志文件，此操作不可撤销。',
                  label: '确认清空',
                  action: async () => {
                    await diagnosticsApi.clear('all');
                    await reloadAll();
                    notifyDiagnosticsChanged();
                    toast.success('已清空诊断日志');
                  },
                })}
              >
                <Trash2 aria-hidden="true" />
                <span>清空日志</span>
              </Button>
            </div>
          }
        />

        <Tabs
          label="诊断与性能工作区"
          value={tab}
          onChange={setTab}
          tabs={[
            {
              id: 'events',
              label: openCount > 0 ? `异常日志 (${openCount})` : '异常日志',
              content: (
                <EventsTab
                  eventsData={eventsData}
                  loading={loadingEvents}
                  levelFilter={levelFilter}
                  onLevelChange={setLevelFilter}
                  sourceFilter={sourceFilter}
                  onSourceChange={setSourceFilter}
                  openOnly={openOnly}
                  onOpenOnlyChange={setOpenOnly}
                  searchQuery={searchQuery}
                  onSearchChange={setSearchQuery}
                  onRefresh={() => void loadEvents()}
                  onSelectEvent={setSelectedEventId}
                  onToggleResolved={handleToggleResolved}
                />
              ),
            },
            {
              id: 'telemetry',
              label: '性能与埋点',
              content: <TelemetryTab summary={telemetryData} loading={loadingTelemetry} />,
            },
          ]}
        />

        <EventDetailDialog
          eventId={selectedEventId}
          hours={hours}
          onClose={() => setSelectedEventId(undefined)}
          onToggleResolved={handleToggleResolved}
        />

        <ConfirmDialog confirm={confirmClear} onClose={() => setConfirmClear(undefined)} />
      </div>
    </div>
  );
}
