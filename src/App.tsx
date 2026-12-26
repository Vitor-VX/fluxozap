import React, { useState, useEffect } from 'react';
import {
  Workflow,
  Users,
  Settings,
  Bot,
  Database,
  Terminal,
  Cloud,
  DollarSign,
  CreditCard,
  Globe,
  AlertTriangle,
} from 'lucide-react';
import { FlowEditor } from './components/flow/FlowEditor';
import { MetaApiSettings } from './components/settings/MetaApiSettings';
import { ConversationsList } from './components/conversations/ConversationsList';
import { LogsViewer } from './components/logs/LogsViewer';
import { MongoDbSettings } from './components/database/MongoDbSettings';
import { R2StorageSettings } from './components/storage/R2StorageSettings';
import { ApiSpendTracker } from './components/analytics/ApiSpendTracker';
import { XpagSettings } from './components/payments/XpagSettings';
import { AccountHeaderSelector } from './components/accounts/AccountHeaderSelector';
import { AccountManagerModal } from './components/accounts/AccountManagerModal';
import { WorkspaceModal } from './components/workspaces/WorkspaceModal';
import { WhatsAppAccount } from './types/flow';
import { getActiveWorkspaceSlug, getWorkspacePath } from './lib/workspace';

type ActiveTab =
  | 'editor'
  | 'conversations'
  | 'payments'
  | 'costs'
  | 'logs'
  | 'mongodb'
  | 'r2'
  | 'settings';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('editor');
  const [hasErrors, setHasErrors] = useState(false);
  const [isMongoConnected, setIsMongoConnected] = useState(false);

  // Active isolated workspace slug from URL
  const currentSlug = getActiveWorkspaceSlug();
  const [isWorkspaceModalOpen, setIsWorkspaceModalOpen] = useState(false);

  // WhatsApp accounts state (NO fake numbers - comes strictly from backend/Meta)
  const [accounts, setAccounts] = useState<WhatsAppAccount[]>([]);
  const [activeAccountId, setActiveAccountId] = useState<string>('');
  const [isAccountModalOpen, setIsAccountModalOpen] = useState(false);

  const fetchAccounts = async () => {
    try {
      const res = await fetch('/api/accounts');
      if (res.ok) {
        const data: WhatsAppAccount[] = await res.json();
        setAccounts(data);
        if (data.length > 0) {
          setActiveAccountId((prev) => {
            if (prev && data.some((a) => a.id === prev)) return prev;
            const def = data.find((a) => a.isDefault) || data[0];
            return def.id;
          });
        } else {
          setActiveAccountId('');
        }
      }
    } catch (err) {
      console.error('Error fetching accounts:', err);
    }
  };

  useEffect(() => {
    fetchAccounts();
  }, []);

  useEffect(() => {
    const checkStatus = async () => {
      try {
        const [logsRes, mongoRes] = await Promise.all([
          fetch('/api/logs?filter=errors'),
          fetch('/api/mongodb/status'),
        ]);

        if (logsRes.ok) {
          const logsData = await logsRes.json();
          setHasErrors(logsData.logs && logsData.logs.length > 0);
        }

        if (mongoRes.ok) {
          const mongoData = await mongoRes.json();
          setIsMongoConnected(mongoData.status === 'connected');
        }
      } catch {
        // silent
      }
    };

    checkStatus();
    const interval = setInterval(checkStatus, 5000);
    return () => clearInterval(interval);
  }, []);

  const activeAccount = accounts.find((a) => a.id === activeAccountId) || accounts[0];

  return (
    <div className="flex flex-col h-screen w-screen bg-slate-50 text-slate-900 select-none overflow-hidden font-sans">
      <header className="h-14 bg-white border-b border-slate-200 px-4 flex items-center justify-between gap-3 shrink-0 z-20">
        {/* Zone 1: Brand + Workspace URL badge + Real Meta Account Selector */}
        <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center shadow-xs">
              <Bot className="w-4 h-4" />
            </div>
            <span className="text-base font-bold tracking-tight text-slate-900 hidden lg:inline">
              FluxoZap
            </span>
          </div>

          {/* Workspace URL Indicator / Switcher */}
          <button
            type="button"
            onClick={() => setIsWorkspaceModalOpen(true)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 text-[11px] font-semibold cursor-pointer transition-colors"
            title="Gerenciar ambientes isolados por URL (bancos de dados separados)"
          >
            <Globe className="w-3.5 h-3.5 text-indigo-600" />
            <span className="font-mono max-w-[110px] truncate">
              {getWorkspacePath(currentSlug)}
            </span>
          </button>

          {/* Real Meta Account Selector OR Disconnected Notice */}
          {accounts.length > 0 ? (
            <AccountHeaderSelector
              accounts={accounts}
              activeAccountId={activeAccountId}
              onSelectAccount={(id) => setActiveAccountId(id)}
              onOpenManageModal={() => setIsAccountModalOpen(true)}
            />
          ) : (
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-[11px] font-semibold cursor-pointer transition-colors"
              title="Nenhum número real da Meta conectado neste ambiente. Clique para configurar."
            >
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              <span className="hidden sm:inline">Nenhum número conectado</span>
            </button>
          )}
        </div>

        {/* Zone 2: Navigation Links */}
        <nav className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('editor')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'editor' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Workflow className="w-3.5 h-3.5 text-blue-600" />
            <span>Fluxo</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('conversations')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'conversations' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Users className="w-3.5 h-3.5 text-teal-600" />
            <span>Conversas</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('payments')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'payments' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <CreditCard className="w-3.5 h-3.5 text-emerald-700" />
            <span>Xpag MX</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('costs')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'costs' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <DollarSign className="w-3.5 h-3.5 text-emerald-600" />
            <span>Custos</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('logs')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'logs' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Terminal className="w-3.5 h-3.5 text-amber-600" />
            <span>Logs</span>
            {hasErrors && <span className="w-2 h-2 rounded-full bg-rose-500 shrink-0" />}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('mongodb')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'mongodb' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Database className="w-3.5 h-3.5 text-emerald-600" />
            <span>Atlas</span>
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                isMongoConnected ? 'bg-emerald-500' : 'bg-slate-300'
              }`}
            />
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('r2')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'r2' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Cloud className="w-3.5 h-3.5 text-orange-600" />
            <span>R2</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'settings' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Settings className="w-3.5 h-3.5 text-slate-600" />
            <span>Meta API</span>
          </button>
        </nav>

        {/* Zone 3: Quick action */}
        <div className="flex items-center gap-2 shrink-0">
          {activeTab !== 'conversations' ? (
            <button
              type="button"
              onClick={() => setActiveTab('conversations')}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer shadow-xs transition-colors whitespace-nowrap shrink-0"
            >
              <Users className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Ver Leads</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setActiveTab('editor')}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-lg cursor-pointer transition-colors whitespace-nowrap shrink-0"
            >
              <Workflow className="w-3.5 h-3.5 text-blue-600" />
              <span className="hidden xl:inline">Editor</span>
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 overflow-hidden relative">
        {activeTab === 'editor' && (
          <FlowEditor
            onFlowSaved={() => {}}
            accountId={activeAccountId}
            accountName={activeAccount?.name}
          />
        )}
        {activeTab === 'conversations' && (
          <ConversationsList accounts={accounts} activeAccountId={activeAccountId} />
        )}
        {activeTab === 'payments' && <XpagSettings />}
        {activeTab === 'costs' && (
          <ApiSpendTracker accounts={accounts} activeAccountId={activeAccountId} />
        )}
        {activeTab === 'logs' && <LogsViewer />}
        {activeTab === 'mongodb' && <MongoDbSettings />}
        {activeTab === 'r2' && <R2StorageSettings />}
        {activeTab === 'settings' && (
          <MetaApiSettings
            onOpenLogs={() => setActiveTab('logs')}
            onAccountsUpdated={fetchAccounts}
          />
        )}
      </main>

      <AccountManagerModal
        isOpen={isAccountModalOpen}
        onClose={() => setIsAccountModalOpen(false)}
        accounts={accounts}
        activeAccountId={activeAccountId}
        onSelectAccount={(id) => setActiveAccountId(id)}
        onRefreshAccounts={fetchAccounts}
      />

      <WorkspaceModal
        isOpen={isWorkspaceModalOpen}
        onClose={() => setIsWorkspaceModalOpen(false)}
        currentSlug={currentSlug}
      />
    </div>
  );
}
