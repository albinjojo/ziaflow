import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUp,
  Bell,
  Calendar,
  Check,
  CheckSquare,
  ChevronRight,
  ExternalLink,
  FileText,
  Home,
  Loader2,
  Menu,
  Mic,
  Plus,
  Search,
  ShieldCheck,
  Video,
  Wallet,
  X,
} from 'lucide-react'
import './App.css'

const API_URL = import.meta.env.VITE_API_URL ?? 'https://ziaflow-api.albinjojo.workers.dev'
const TOKEN_KEY = 'ziaflow_api_token'

const navItems = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'calendar', label: 'Calendar', icon: Calendar },
  { id: 'tasks', label: 'Tasks', icon: CheckSquare },
  { id: 'expenses', label: 'Expenses', icon: Wallet },
  { id: 'notes', label: 'Notes', icon: FileText },
]

const indiaDate = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())

const formatTime = (value) =>
  value
    ? new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        hour: 'numeric',
        minute: '2-digit',
      }).format(new Date(value))
    : ''

const greeting = () => {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(new Date()),
  )
  if (hour < 12) return 'Good morning'
  if (hour < 17) return 'Good afternoon'
  return 'Good evening'
}

const readToken = () => sessionStorage.getItem(TOKEN_KEY) ?? ''

function Logo() {
  return (
    <div className="brand-mark" aria-hidden="true">
      <span />
      <span />
    </div>
  )
}

function Sidebar({ active, onChange, connected, onSettings, open, onClose }) {
  return (
    <aside className={`sidebar ${open ? 'sidebar-open' : ''}`}>
      <div className="sidebar-top">
        <button className="brand" onClick={() => onChange('home')}>
          <Logo />
          <span>Ziaflow</span>
        </button>
        <button className="mobile-close" onClick={onClose} aria-label="Close menu">
          <X size={18} />
        </button>
      </div>

      <button className="new-thread" onClick={() => onChange('home')}>
        <Plus size={17} />
        New command
        <span>⌘ K</span>
      </button>

      <nav className="nav-list" aria-label="Primary navigation">
        <p className="nav-label">Workspace</p>
        {navItems.map((item) => {
          const Icon = item.icon
          return (
            <button
              key={item.id}
              className={active === item.id ? 'nav-item active' : 'nav-item'}
              onClick={() => {
                onChange(item.id)
                onClose()
              }}
            >
              <Icon size={18} strokeWidth={1.8} />
              {item.label}
              {item.id === 'notes' && <span className="soon-pill">Soon</span>}
            </button>
          )
        })}
      </nav>

      <div className="sidebar-footer">
        <button className="profile" onClick={onSettings}>
          <span className="avatar">A</span>
          <span className="profile-copy">
            <strong>Albi</strong>
            <small>{connected ? 'Zia is online' : 'Connect backend'}</small>
          </span>
          <span className={`status-dot ${connected ? 'online' : ''}`} />
        </button>
      </div>
    </aside>
  )
}

function EventRow({ event }) {
  return (
    <article className="event-row">
      <div className="event-time">
        <strong>{event.allDay ? 'All day' : formatTime(event.start)}</strong>
        {!event.allDay && <span>{formatTime(event.end)}</span>}
      </div>
      <div className="event-line" />
      <div className="event-copy">
        <strong>{event.title}</strong>
        <span>{event.location || (event.meetLink ? 'Google Meet' : 'Calendar')}</span>
      </div>
      {event.meetLink ? (
        <a className="icon-link meet" href={event.meetLink} target="_blank" rel="noreferrer" aria-label="Join Google Meet">
          <Video size={16} />
        </a>
      ) : event.link ? (
        <a className="icon-link" href={event.link} target="_blank" rel="noreferrer" aria-label="Open Calendar event">
          <ExternalLink size={15} />
        </a>
      ) : null}
    </article>
  )
}

function TaskRow({ task }) {
  return (
    <article className="task-row">
      <span className="task-check"><Check size={12} /></span>
      <div>
        <strong>{task.title}</strong>
        <span>{task.category || task.priority || 'Personal'}</span>
      </div>
      {task.priority === 'high' && <span className="priority">High</span>}
    </article>
  )
}

function EmptyState({ icon: Icon, title, text }) {
  return (
    <div className="empty-state">
      <span><Icon size={20} /></span>
      <strong>{title}</strong>
      <p>{text}</p>
    </div>
  )
}

function RightRail({ agenda, tasks, expenses, connected, loading }) {
  return (
    <aside className="right-rail">
      <section className="rail-section">
        <div className="section-heading">
          <div><span className="eyebrow">Today</span><h3>Your day</h3></div>
          <button aria-label="Open calendar"><Calendar size={17} /></button>
        </div>
        {loading ? (
          <div className="mini-loader"><Loader2 size={18} className="spin" /> Syncing your day</div>
        ) : agenda.length ? (
          <div className="event-list">{agenda.slice(0, 4).map((event) => <EventRow key={event.id} event={event} />)}</div>
        ) : (
          <EmptyState icon={Calendar} title={connected ? 'Calendar is clear' : 'Not connected'} text={connected ? 'Nothing scheduled for today.' : 'Connect your backend to load your day.'} />
        )}
      </section>

      <section className="rail-section compact">
        <div className="section-heading">
          <div><span className="eyebrow">Focus</span><h3>Tasks</h3></div>
          <span className="count-pill">{tasks.length}</span>
        </div>
        {tasks.length ? <div>{tasks.slice(0, 3).map((task) => <TaskRow key={task.id} task={task} />)}</div> : <p className="muted-copy">No tasks due today.</p>}
      </section>

      <section className="spend-card">
        <div>
          <span className="eyebrow">Spent today</span>
          <strong>₹{Number(expenses?.total ?? 0).toLocaleString('en-IN')}</strong>
        </div>
        <div className="spend-orbit"><Wallet size={19} /></div>
        <div className="spend-footer">
          <span>{expenses?.count ?? 0} entries</span>
          <span>{expenses?.categories?.[0]?.category ?? 'No spending yet'}</span>
        </div>
      </section>
    </aside>
  )
}

function ActionCard({ data, token, onResolved }) {
  const [state, setState] = useState('pending')
  const [error, setError] = useState('')
  const pending = data.pending

  const resolve = async (kind) => {
    setState('loading')
    setError('')
    try {
      const endpoint = kind === 'confirm' ? data.confirmEndpoint : data.rejectEndpoint
      const response = await fetch(`${API_URL}${endpoint}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error?.message ?? 'Action failed')
      setState(kind === 'confirm' ? 'confirmed' : 'rejected')
      onResolved(kind, body.data)
    } catch (requestError) {
      setState('pending')
      setError(requestError.message)
    }
  }

  return (
    <div className={`action-card ${state}`}>
      <div className="action-icon"><ShieldCheck size={19} /></div>
      <div className="action-content">
        <span className="eyebrow">Confirmation required</span>
        <strong>{pending.confirmation}</strong>
        {state === 'confirmed' && <p className="success-copy">Done. Your changes are live.</p>}
        {state === 'rejected' && <p className="muted-copy">Action cancelled.</p>}
        {error && <p className="error-copy">{error}</p>}
        {state === 'pending' && (
          <div className="action-buttons">
            <button className="confirm-btn" onClick={() => resolve('confirm')}><Check size={15} /> Confirm</button>
            <button className="reject-btn" onClick={() => resolve('reject')}><X size={15} /> Cancel</button>
          </div>
        )}
        {state === 'loading' && <div className="mini-loader"><Loader2 size={16} className="spin" /> Applying securely</div>}
      </div>
    </div>
  )
}

function ResultBlock({ data }) {
  if (data.action === 'get_schedule') {
    const events = data.result?.events ?? []
    const tasks = data.result?.tasks ?? []
    return (
      <div className="result-block">
        <p>{events.length || tasks.length ? `You have ${events.length} event${events.length === 1 ? '' : 's'} and ${tasks.length} task${tasks.length === 1 ? '' : 's'}.` : 'Your schedule is clear.'}</p>
        {events.map((event) => <EventRow key={event.id} event={event} />)}
        {tasks.map((task) => <TaskRow key={task.id} task={task} />)}
      </div>
    )
  }
  if (data.action === 'get_expense_summary') {
    return <div className="result-block"><p>You spent <strong>₹{Number(data.result?.total ?? 0).toLocaleString('en-IN')}</strong> across {data.result?.count ?? 0} entries.</p></div>
  }
  if (data.action === 'list_tasks') {
    return <div className="result-block">{data.result?.length ? data.result.map((task) => <TaskRow key={task.id} task={task} />) : <p>You have no matching tasks.</p>}</div>
  }
  if (data.needsClarification) {
    return <div className="result-block"><p>I found multiple matches. Add the event title so I can identify the right one.</p>{data.result?.candidates?.map((event) => <EventRow key={event.googleEventId} event={{ ...event, id: event.googleEventId }} />)}</div>
  }
  if (data.result?.found === false) return <div className="result-block"><p>{data.result.message}</p></div>
  return <div className="result-block"><p>Command completed.</p></div>
}

function ChatView({ token, onNeedToken, onRefresh }) {
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [messages, setMessages] = useState([])
  const endRef = useRef(null)

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages, loading])

  const submit = async (preset) => {
    const message = (preset ?? input).trim()
    if (!message || loading) return
    if (!token) { onNeedToken(); return }
    setInput('')
    setMessages((current) => [...current, { id: crypto.randomUUID(), role: 'user', text: message }])
    setLoading(true)
    try {
      const response = await fetch(`${API_URL}/api/assistant/command`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error?.message ?? 'Zia could not process that command.')
      setMessages((current) => [...current, { id: crypto.randomUUID(), role: 'zia', data: body.data }])
    } catch (requestError) {
      setMessages((current) => [...current, { id: crypto.randomUUID(), role: 'zia', error: requestError.message }])
    } finally {
      setLoading(false)
    }
  }

  return (
    <main className="conversation">
      <div className="conversation-scroll">
        {!messages.length ? (
          <div className="welcome-state">
            <div className="zia-orb"><Logo /><span className="orb-ring" /></div>
            <span className="eyebrow">Personal intelligence</span>
            <h1>{greeting()}, Albi.</h1>
            <p>What should we get done?</p>
            <div className="suggestions">
              <button onClick={() => submit("What's on my schedule today?")}><Calendar size={16} /><span>Today’s schedule</span><ChevronRight size={15} /></button>
              <button onClick={() => submit('How much did I spend today?')}><Wallet size={16} /><span>Today’s spending</span><ChevronRight size={15} /></button>
              <button onClick={() => submit('What tasks are due today?')}><CheckSquare size={16} /><span>Tasks due today</span><ChevronRight size={15} /></button>
            </div>
          </div>
        ) : (
          <div className="message-list">
            {messages.map((message) => (
              <div key={message.id} className={`message ${message.role}`}>
                {message.role === 'zia' && <div className="message-avatar"><Logo /></div>}
                <div className="message-body">
                  {message.text && <p>{message.text}</p>}
                  {message.error && <p className="error-copy">{message.error}</p>}
                  {message.data?.requiresConfirmation ? (
                    <ActionCard data={message.data} token={token} onResolved={onRefresh} />
                  ) : message.data ? <ResultBlock data={message.data} /> : null}
                </div>
              </div>
            ))}
            {loading && <div className="message zia"><div className="message-avatar"><Logo /></div><div className="thinking"><span /><span /><span /></div></div>}
            <div ref={endRef} />
          </div>
        )}
      </div>

      <div className="composer-wrap">
        <div className="composer">
          <button className="composer-tool" aria-label="Add context"><Plus size={18} /></button>
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit() }
            }}
            placeholder={token ? 'Ask Zia to plan, find, create, or remember…' : 'Connect your backend to start…'}
            rows={1}
          />
          <button className="mic-button" aria-label="Voice input coming soon"><Mic size={18} /></button>
          <button className="send-button" onClick={() => submit()} disabled={!input.trim() || loading} aria-label="Send command">
            {loading ? <Loader2 size={17} className="spin" /> : <ArrowUp size={18} />}
          </button>
        </div>
        <p>Zia can make mistakes. Review important actions before confirming.</p>
      </div>
    </main>
  )
}

function CollectionView({ active, agenda, tasks, expenses }) {
  const copy = {
    calendar: ['Calendar', 'Your time, clearly organized.'],
    tasks: ['Tasks', 'Everything that still needs your attention.'],
    expenses: ['Expenses', 'A calm view of where your money went.'],
    notes: ['Notes', 'Your Obsidian knowledge layer is coming next.'],
  }[active]

  return (
    <main className="collection-view">
      <div className="collection-header"><span className="eyebrow">Ziaflow</span><h1>{copy[0]}</h1><p>{copy[1]}</p></div>
      <div className="collection-grid">
        {active === 'calendar' && (agenda.length ? agenda.map((event) => <EventRow key={event.id} event={event} />) : <EmptyState icon={Calendar} title="A clear day" text="Ask Zia to schedule something." />)}
        {active === 'tasks' && (tasks.length ? tasks.map((task) => <TaskRow key={task.id} task={task} />) : <EmptyState icon={CheckSquare} title="Nothing due" text="Your task list is clear for today." />)}
        {active === 'expenses' && <section className="expense-detail"><span className="eyebrow">Today</span><strong>₹{Number(expenses?.total ?? 0).toLocaleString('en-IN')}</strong><p>{expenses?.count ?? 0} recorded expenses</p>{expenses?.categories?.map((item) => <div className="category-row" key={item.category}><span>{item.category}</span><strong>₹{item.total.toLocaleString('en-IN')}</strong></div>)}</section>}
        {active === 'notes' && <EmptyState icon={FileText} title="Obsidian comes next" text="Notes and long-term knowledge will live in your own vault." />}
      </div>
    </main>
  )
}

function TokenModal({ open, onClose, onSave, hasToken }) {
  const [value, setValue] = useState('')
  if (!open) return null
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <div className="token-modal" role="dialog" aria-modal="true" aria-labelledby="token-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-icon"><ShieldCheck size={22} /></div>
        <span className="eyebrow">Private connection</span>
        <h2 id="token-title">Connect Ziaflow</h2>
        <p>Your API access token stays in this browser tab and disappears when the session closes.</p>
        <label htmlFor="api-token">API access token</label>
        <input id="api-token" type="password" value={value} onChange={(event) => setValue(event.target.value)} placeholder={hasToken ? 'Token already saved for this session' : 'Paste token'} autoFocus />
        <div className="modal-actions">
          <button className="reject-btn" onClick={onClose}>Cancel</button>
          <button className="confirm-btn" disabled={!value.trim()} onClick={() => { onSave(value.trim()); setValue('') }}>Connect securely</button>
        </div>
      </div>
    </div>
  )
}

function App() {
  const [active, setActive] = useState('home')
  const [token, setToken] = useState(readToken)
  const [tokenModal, setTokenModal] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [agenda, setAgenda] = useState([])
  const [tasks, setTasks] = useState([])
  const [expenses, setExpenses] = useState(null)
  const [syncError, setSyncError] = useState('')

  const headers = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token])

  const loadDashboard = useCallback(async () => {
    if (!token) return
    setLoading(true)
    setSyncError('')
    try {
      const [calendarResponse, tasksResponse, expensesResponse] = await Promise.all([
        fetch(`${API_URL}/api/calendar/events?period=today`, { headers }),
        fetch(`${API_URL}/api/tasks?status=open&due=today`, { headers }),
        fetch(`${API_URL}/api/expenses/summary?date=${indiaDate()}`, { headers }),
      ])
      const [calendarBody, tasksBody, expensesBody] = await Promise.all([
        calendarResponse.json(), tasksResponse.json(), expensesResponse.json(),
      ])
      if (![calendarResponse, tasksResponse, expensesResponse].every((response) => response.ok)) {
        throw new Error(calendarBody.error?.message ?? tasksBody.error?.message ?? expensesBody.error?.message ?? 'Could not sync dashboard')
      }
      setAgenda(calendarBody.data ?? [])
      setTasks(tasksBody.data ?? [])
      setExpenses(expensesBody.data ?? null)
    } catch (requestError) {
      setSyncError(requestError.message)
    } finally {
      setLoading(false)
    }
  }, [headers, token])

  useEffect(() => {
    const timer = window.setTimeout(() => loadDashboard(), 0)
    return () => window.clearTimeout(timer)
  }, [loadDashboard])

  const saveToken = (value) => {
    sessionStorage.setItem(TOKEN_KEY, value)
    setToken(value)
    setTokenModal(false)
  }

  return (
    <div className="app-shell">
      <Sidebar active={active} onChange={setActive} connected={Boolean(token)} onSettings={() => setTokenModal(true)} open={menuOpen} onClose={() => setMenuOpen(false)} />
      <section className="workspace">
        <header className="topbar">
          <button className="menu-button" onClick={() => setMenuOpen(true)} aria-label="Open menu"><Menu size={19} /></button>
          <div className="breadcrumbs"><span>Personal workspace</span><ChevronRight size={14} /><strong>{navItems.find((item) => item.id === active)?.label ?? 'Home'}</strong></div>
          <div className="top-actions">
            <button aria-label="Search"><Search size={18} /></button>
            <button aria-label="Notifications" className="notification"><Bell size={18} /><span /></button>
            <button className="connect-button" onClick={() => setTokenModal(true)}><span className={`status-dot ${token ? 'online' : ''}`} />{token ? 'Connected' : 'Connect'}</button>
          </div>
        </header>

        {syncError && <div className="sync-banner"><X size={15} />{syncError}<button onClick={() => setTokenModal(true)}>Reconnect</button></div>}

        <div className="content-grid">
          {active === 'home' ? <ChatView token={token} onNeedToken={() => setTokenModal(true)} onRefresh={loadDashboard} /> : <CollectionView active={active} agenda={agenda} tasks={tasks} expenses={expenses} />}
          <RightRail agenda={agenda} tasks={tasks} expenses={expenses} connected={Boolean(token)} loading={loading} />
        </div>
      </section>
      <TokenModal open={tokenModal} onClose={() => setTokenModal(false)} onSave={saveToken} hasToken={Boolean(token)} />
    </div>
  )
}

export default App
