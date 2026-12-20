import { useRef, useState } from 'react';
import { BellRing, Menu, Package, RefreshCw, UserCheck, X } from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { ThemeToggle } from '../components/ThemeToggle';
import { workspaces } from './workspaces';

export function WorkspaceShell({
    role, operatorName, setOperatorName, activeTab, setActiveTab, switchRole,
    counts, health, loading, onRefresh, children,
}) {
    const [menuOpen, setMenuOpen] = useState(false);
    const menuButton = useRef(null);
    const closeMenu = () => {
        setMenuOpen(false);
        menuButton.current?.focus();
    };
    const navItems = workspaces[role].tabs;
    const pageTitle = navItems.find((n) => n.id === activeTab)?.label ?? 'StockPilot';
    return (<div className="app-shell" onKeyDown={(event) => {
        if (menuOpen && event.key === 'Escape') closeMenu();
    }}>
      <header className="topbar">
        <button type="button" className="btn menu-toggle" aria-controls="workspace-menu"
          aria-expanded={menuOpen} aria-label="Workspace menu" ref={menuButton}
          onClick={() => setMenuOpen(!menuOpen)}>
          {menuOpen ? <X aria-hidden="true"/> : <Menu aria-hidden="true"/>}
        </button>
        <h1 className="topbar-title">{pageTitle}</h1>
        <div className="topbar-actions">
          <span className="badge">
            <UserCheck size={14} aria-hidden="true"/>
            <span>{operatorName || role}</span>
          </span>
          <button type="button" className="btn btn-sm" onClick={() => {
            if (role !== 'manager') switchRole('manager');
            setActiveTab('suppliers');
            setMenuOpen(false);
        }} aria-label={`View ${counts.alerts} open alerts`}>
            <BellRing size={15} aria-hidden="true"/>
            <span>{counts.alerts} Alerts</span>
          </button>
          <button type="button" className="btn btn-sm" aria-label="Refresh" disabled={loading} onClick={onRefresh}>
            <RefreshCw size={15} aria-hidden="true"/>
            <span>Refresh</span>
          </button>
        </div>
      </header>

      <aside id="workspace-menu" data-open={menuOpen} className="sidebar" aria-label="Primary navigation">
        <div className="brand-lockup">
          <div className="brand-mark" aria-hidden="true">
            <Package size={20}/>
          </div>
          <div>
            <p className="brand-title">StockPilot</p>
            <p className="brand-sub">MSME Supply Chain BI</p>
          </div>
        </div>

        <div style={{
            display: 'grid',
            gap: '0.5rem',
            padding: '0.65rem',
            borderRadius: '10px',
            background: 'var(--surface-alt)',
            border: '1px solid var(--border)',
        }}>
          <div className="field" style={{ minInlineSize: 0 }}>
            <label htmlFor="role-select">Active User Role</label>
            <select id="role-select" value={role} onChange={(e) => switchRole(e.target.value)}>
              {Object.entries(workspaces).map(([id, workspace]) => (
                <option key={id} value={id}>{workspace.label}</option>
              ))}
            </select>
          </div>
          <div className="field" style={{ minInlineSize: 0 }}>
            <label htmlFor="operator-name">Acting As</label>
            <input id="operator-name" type="text" value={operatorName} onChange={(e) => setOperatorName(e.target.value)}/>
          </div>
        </div>

        <nav aria-label="Workspace sections">
          <ul className="nav-list">
            {navItems.map((item) => {
            const Icon = item.icon;
            const count = counts[item.badge];
            return (<li key={item.id}>
                  <button type="button" className="nav-btn" aria-current={activeTab === item.id ? 'page' : undefined} onClick={() => {
                      setActiveTab(item.id);
                      closeMenu();
                  }}>
                    <Icon size={17} aria-hidden="true"/>
                    <span>{item.label}</span>
                    {count ? <span className="nav-badge">{count}</span> : null}
                  </button>
                </li>);
        })}
          </ul>
        </nav>

        <div className="sidebar-footer">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="hint">DB / ML Health</span>
            <StatusBadge tone={health?.status === 'ok' ? 'ok' : health?.status === 'degraded' ? 'warn' : 'danger'} label={health?.status === 'ok'
            ? 'All Online'
            : health?.status === 'degraded'
                ? 'ML Offline'
                : 'Offline'}/>
          </div>
          <ThemeToggle />
        </div>
      </aside>

      <main className="main-content">{children}</main>
    </div>);
}
