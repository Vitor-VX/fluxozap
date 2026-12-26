import React, { useState, useEffect } from 'react';
import {
  X,
  Globe,
  Plus,
  Copy,
  Check,
  Lock,
  ExternalLink,
  ShieldCheck,
  Loader2,
  Database,
  Link2,
} from 'lucide-react';
import { WorkspaceInfo } from '../../types/flow';
import { getWorkspacePath, navigateToWorkspace } from '../../lib/workspace';

interface WorkspaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentSlug: string;
}

export const WorkspaceModal: React.FC<WorkspaceModalProps> = ({
  isOpen,
  onClose,
  currentSlug,
}) => {
  const [workspaces, setWorkspaces] = useState<WorkspaceInfo[]>([]);
  const [currentInfo, setCurrentInfo] = useState<
    (WorkspaceInfo & { dedicatedWebhookUrl?: string; accountsCount?: number }) | null
  >(null);
  const [newSlug, setNewSlug] = useState('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [isPrivate, setIsPrivate] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadData = async () => {
    try {
      const [curRes, listRes] = await Promise.all([
        fetch('/api/workspace/current'),
        fetch('/api/workspaces'),
      ]);
      if (curRes.ok) setCurrentInfo(await curRes.json());
      if (listRes.ok) setWorkspaces(await listRes.json());
    } catch (err) {
      console.error('Error loading workspaces:', err);
    }
  };

  useEffect(() => {
    if (isOpen) {
      loadData();
      setError(null);
    }
  }, [isOpen, currentSlug]);

  if (!isOpen) return null;

  const copyText = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newSlug
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[^a-z0-9_-]/g, '');

    if (!cleaned || cleaned.length < 2) {
      setError('Digite uma URL curta válida com pelo menos 2 caracteres (ex: joao, meu-funil).');
      return;
    }

    setIsCreating(true);
    setError(null);
    try {
      const res = await fetch('/api/workspaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: cleaned,
          name: newName.trim() || cleaned,
          description: newDesc.trim(),
          isPrivate,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || 'Erro ao criar ambiente isolado.');
        return;
      }
      setNewSlug('');
      setNewName('');
      setNewDesc('');
      await loadData();
    } catch (err: any) {
      setError(err.message || 'Erro de rede.');
    } finally {
      setIsCreating(false);
    }
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const activeUrl = `${origin}${getWorkspacePath(currentSlug)}`;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center">
              <Globe className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Ambientes Isolados por URL (Bancos Separados)
              </h2>
              <p className="text-xs text-slate-500">
                Cada URL tem seus próprios números, funis, clientes, MongoDB Atlas, R2 e Xpag Global.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto flex-1 space-y-5 text-xs">
          {/* Active workspace box */}
          <div className="p-4 rounded-xl bg-indigo-50 border border-indigo-200 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 text-indigo-700" />
                <span className="font-bold text-indigo-950 text-sm">
                  Você está no ambiente: {currentInfo?.name || currentSlug}
                </span>
              </div>
              <span className="px-2 py-0.5 rounded bg-indigo-600 text-white font-mono text-[10px]">
                {getWorkspacePath(currentSlug)}
              </span>
            </div>

            <div className="space-y-2">
              <div>
                <span className="text-[11px] font-semibold text-indigo-900 block mb-1">
                  Link direto deste painel:
                </span>
                <div className="flex gap-2">
                  <input
                    readOnly
                    value={activeUrl}
                    className="flex-1 px-3 py-1.5 bg-white border border-indigo-200 rounded-lg font-mono text-[11px] text-slate-800"
                  />
                  <button
                    type="button"
                    onClick={() => copyText(activeUrl, 'active')}
                    className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-semibold flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    {copiedKey === 'active' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedKey === 'active' ? 'Copiado!' : 'Copiar'}</span>
                  </button>
                </div>
              </div>

              {currentInfo && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  <div>
                    <span className="text-[10px] font-semibold text-indigo-800 block mb-1">
                      Webhook Meta Inteligente (Global):
                    </span>
                    <div className="flex gap-1">
                      <input
                        readOnly
                        value={currentInfo.webhookUrl}
                        className="flex-1 px-2 py-1 bg-white border border-indigo-200 rounded font-mono text-[10px] text-slate-700 min-w-0"
                      />
                      <button
                        type="button"
                        onClick={() => copyText(currentInfo.webhookUrl, 'wh_global')}
                        className="px-2 py-1 bg-white border border-indigo-200 rounded text-indigo-700 hover:bg-indigo-100 cursor-pointer shrink-0"
                        title="Copiar webhook global"
                      >
                        {copiedKey === 'wh_global' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      </button>
                    </div>
                  </div>
                  <div>
                    <span className="text-[10px] font-semibold text-indigo-800 block mb-1">
                      Webhook Meta Exclusivo desta URL:
                    </span>
                    <div className="flex gap-1">
                      <input
                        readOnly
                        value={currentInfo.dedicatedWebhookUrl || `${origin}/api/webhook/${currentSlug}`}
                        className="flex-1 px-2 py-1 bg-white border border-indigo-200 rounded font-mono text-[10px] text-slate-700 min-w-0"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          copyText(
                            currentInfo.dedicatedWebhookUrl || `${origin}/api/webhook/${currentSlug}`,
                            'wh_ded'
                          )
                        }
                        className="px-2 py-1 bg-white border border-indigo-200 rounded text-indigo-700 hover:bg-indigo-100 cursor-pointer shrink-0"
                        title="Copiar webhook exclusivo"
                      >
                        {copiedKey === 'wh_ded' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Privacy explanation */}
          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-start gap-2.5 text-emerald-900">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <p className="text-[11px] leading-relaxed">
              <strong>Isolamento Total:</strong> Envie a página principal (<code>/</code>) para seu amigo usar com
              os dados dele, e use sua URL privada (ex: <code>/w/joao</code>). Os bancos de dados nunca se misturam.
              Quando uma mensagem chega no Webhook global (<code>/api/webhook</code>), o servidor identifica o{' '}
              <code>phone_number_id</code> e roteia automaticamente para o ambiente certo!
            </p>
          </div>

          {/* Create new workspace form */}
          <form onSubmit={handleCreate} className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-3">
            <h3 className="font-bold text-slate-900 flex items-center gap-1.5 text-xs">
              <Plus className="w-4 h-4 text-indigo-600" />
              Criar Nova URL Isolada (Novo Banco de Dados)
            </h3>

            {error && (
              <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[11px]">
                {error}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Caminho da URL (Slug) *
                </label>
                <div className="flex items-center">
                  <span className="px-2.5 py-2 bg-slate-200 border border-r-0 border-slate-300 rounded-l-lg text-slate-600 font-mono text-[11px]">
                    /w/
                  </span>
                  <input
                    type="text"
                    required
                    value={newSlug}
                    onChange={(e) =>
                      setNewSlug(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))
                    }
                    placeholder="ex: joao ou mexico"
                    className="flex-1 px-3 py-2 bg-white border border-slate-300 rounded-r-lg font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Nome de Identificação</label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Ex: Painel do João"
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <label className="flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isPrivate}
                  onChange={(e) => setIsPrivate(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <Lock className="w-3.5 h-3.5 text-slate-500" />
                <span>Ocultar esta URL quando acessarem outra página</span>
              </label>

              <button
                type="submit"
                disabled={isCreating}
                className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
              >
                {isCreating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                <span>Criar URL</span>
              </button>
            </div>
          </form>

          {/* List of visible workspaces */}
          <div className="space-y-2">
            <h3 className="font-bold text-slate-800 text-xs flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5 text-slate-500" />
              {currentSlug === 'default'
                ? `Ambientes cadastrados (${workspaces.length})`
                : 'Seu ambiente isolado atual'}
            </h3>
            <div className="space-y-2">
              {workspaces.map((ws) => {
                const isActive = ws.slug === currentSlug;
                const pathStr = getWorkspacePath(ws.slug);
                return (
                  <div
                    key={ws.slug}
                    className={`p-3 rounded-xl border flex items-center justify-between gap-3 ${
                      isActive
                        ? 'border-indigo-400 bg-indigo-50/40'
                        : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-900 truncate">{ws.name}</span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono text-[10px] border border-slate-200">
                          {pathStr}
                        </span>
                        {ws.isPrivate && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] text-amber-700">
                            <Lock className="w-2.5 h-2.5" /> Privado
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-slate-400 font-mono truncate mt-0.5">{ws.url}</p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => copyText(ws.url, `ws_${ws.slug}`)}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-medium flex items-center gap-1 cursor-pointer"
                      >
                        {copiedKey === `ws_${ws.slug}` ? (
                          <Check className="w-3 h-3 text-emerald-600" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        <span>Copiar</span>
                      </button>

                      {!isActive && (
                        <button
                          type="button"
                          onClick={() => navigateToWorkspace(ws.slug)}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-semibold flex items-center gap-1 cursor-pointer"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>Abrir</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-slate-100 bg-slate-50 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-lg text-xs cursor-pointer"
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
};
