import React, { useState, useEffect } from 'react';
import {
  CreditCard,
  Landmark,
  Store,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Send,
  Clock,
} from 'lucide-react';
import { XpagPayment } from '../../types/flow';

interface XpagConfigState {
  environment: 'sandbox' | 'production';
  baseUrl: string;
  chargeEndpoint: string;
  apiKey: string;
  secretKey: string;
  webhookSecret: string;
  defaultCurrency: 'MXN';
  speiExpirationHours: number;
  oxxoExpirationHours: number;
  autoNotifyWhatsapp: boolean;
  paidConfirmationMessage: string;
  hasApiKey?: boolean;
  hasSecretKey?: boolean;
  hasWebhookSecret?: boolean;
  maskedApiKey?: string;
  maskedSecretKey?: string;
  maskedWebhookSecret?: string;
  isConfigured?: boolean;
  webhookUrl?: string;
  globalWebhookUrl?: string;
}

export const XpagSettings: React.FC = () => {
  const [config, setConfig] = useState<XpagConfigState>({
    environment: 'sandbox',
    baseUrl: 'https://api.xpag.global',
    chargeEndpoint: '/v1/charges',
    apiKey: '',
    secretKey: '',
    webhookSecret: '',
    defaultCurrency: 'MXN',
    speiExpirationHours: 24,
    oxxoExpirationHours: 72,
    autoNotifyWhatsapp: true,
    paidConfirmationMessage:
      '✅ *¡Pago confirmado!* Recibimos tu pago por *{{valor}} MXN* (Ref: {{referencia}}).',
  });

  const [payments, setPayments] = useState<XpagPayment[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [testMethod, setTestMethod] = useState<'SPEI' | 'OXXO'>('SPEI');
  const [testAmount, setTestAmount] = useState('299.00');
  const [testPhone, setTestPhone] = useState('');
  const [feedback, setFeedback] = useState<{ success: boolean; message: string } | null>(null);
  const [lastPayment, setLastPayment] = useState<XpagPayment | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadData = async () => {
    try {
      const [cfgRes, payRes] = await Promise.all([
        fetch('/api/xpag/config'),
        fetch('/api/xpag/payments'),
      ]);
      if (cfgRes.ok) {
        const cfg = await cfgRes.json();
        setConfig((prev) => ({
          ...prev,
          ...cfg,
          apiKey: '',
          secretKey: '',
          webhookSecret: '',
        }));
      }
      if (payRes.ok) {
        setPayments(await payRes.json());
      }
    } catch (err) {
      console.error('Error loading Xpag data:', err);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const copyText = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/xpag/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setFeedback({ success: true, message: data.message });
        if (data.config) {
          setConfig((prev) => ({
            ...prev,
            ...data.config,
            apiKey: '',
            secretKey: '',
            webhookSecret: '',
          }));
        }
      } else {
        setFeedback({ success: false, message: data.error || 'Erro ao salvar.' });
      }
    } catch (err: any) {
      setFeedback({ success: false, message: err.message });
    } finally {
      setIsSaving(false);
    }
  };

  const handleGenerateTest = async () => {
    setIsTesting(true);
    setFeedback(null);
    setLastPayment(null);
    try {
      const res = await fetch('/api/xpag/test-charge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: testMethod,
          amount: parseFloat(testAmount) || 150,
          description: `Prueba ${testMethod} Xpag Global`,
          phoneNumber: testPhone.trim() || 'simulator_user',
        }),
      });
      const data = await res.json();
      if (res.ok && data.success && data.payment) {
        setLastPayment(data.payment);
        setFeedback({
          success: true,
          message: `Cobrança ${testMethod} gerada (${data.payment.environment === 'sandbox' ? 'Sandbox' : 'Produção'})!`,
        });
        loadData();
      } else {
        setFeedback({ success: false, message: data.error || 'Falha ao gerar cobrança.' });
      }
    } catch (err: any) {
      setFeedback({ success: false, message: err.message });
    } finally {
      setIsTesting(false);
    }
  };

  const handleSimulatePaid = async (id: string) => {
    try {
      const res = await fetch(`/api/xpag/payments/${encodeURIComponent(id)}/simulate-paid`, {
        method: 'POST',
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setFeedback({
          success: true,
          message: 'Pagamento marcado como pago! Notificação disparada no histórico do lead.',
        });
        loadData();
      }
    } catch (err: any) {
      setFeedback({ success: false, message: err.message });
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header */}
        <div className="bg-white p-6 rounded-2xl border border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-700 text-white flex items-center justify-center">
              <CreditCard className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                Xpag Global — Pagamentos México (SPEI &amp; OXXO)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Gere transferências SPEI (CLABE) e boletos OXXO diretamente no meio do funil do WhatsApp. Credenciais exclusivas deste ambiente.
              </p>
            </div>
          </div>

          <span
            className={`px-3 py-1 rounded-full text-xs font-semibold border ${
              config.environment === 'production' && config.isConfigured
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : 'bg-amber-50 text-amber-800 border-amber-200'
            }`}
          >
            {config.environment === 'production' && config.isConfigured
              ? 'Modo Produção Ativo'
              : 'Modo Sandbox / Teste'}
          </span>
        </div>

        {feedback && (
          <div
            className={`p-3.5 rounded-xl border text-xs flex items-center gap-2 ${
              feedback.success
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}
          >
            {feedback.success ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
        )}

        {/* Config form */}
        <form onSubmit={handleSave} className="bg-white p-6 rounded-2xl border border-slate-200 space-y-4 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">Credenciais da API Xpag Global</h3>
            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg">
              <button
                type="button"
                onClick={() => setConfig({ ...config, environment: 'sandbox' })}
                className={`px-3 py-1 rounded-md font-semibold cursor-pointer ${
                  config.environment === 'sandbox' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'
                }`}
              >
                Sandbox (Teste)
              </button>
              <button
                type="button"
                onClick={() => setConfig({ ...config, environment: 'production' })}
                className={`px-3 py-1 rounded-md font-semibold cursor-pointer ${
                  config.environment === 'production' ? 'bg-emerald-600 text-white shadow-2xs' : 'text-slate-600'
                }`}
              >
                Produção Real
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Base URL da API</label>
              <input
                type="text"
                value={config.baseUrl}
                onChange={(e) => setConfig({ ...config, baseUrl: e.target.value })}
                placeholder="https://api.xpag.global"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Endpoint de Cobrança</label>
              <input
                type="text"
                value={config.chargeEndpoint}
                onChange={(e) => setConfig({ ...config, chargeEndpoint: e.target.value })}
                placeholder="/v1/charges"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <div className="flex justify-between mb-1">
                <label className="font-semibold text-slate-700">API Key / Bearer Token</label>
                {config.hasApiKey && (
                  <span className="text-[10px] text-emerald-600">Salva ({config.maskedApiKey})</span>
                )}
              </div>
              <input
                type="password"
                value={config.apiKey}
                onChange={(e) => setConfig({ ...config, apiKey: e.target.value })}
                placeholder={config.hasApiKey ? 'Deixe vazio para manter' : 'Cole sua API Key Xpag'}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
              />
            </div>

            <div>
              <div className="flex justify-between mb-1">
                <label className="font-semibold text-slate-700">Secret Key (Opcional)</label>
                {config.hasSecretKey && (
                  <span className="text-[10px] text-emerald-600">Salva ({config.maskedSecretKey})</span>
                )}
              </div>
              <input
                type="password"
                value={config.secretKey}
                onChange={(e) => setConfig({ ...config, secretKey: e.target.value })}
                placeholder={config.hasSecretKey ? 'Deixe vazio para manter' : 'X-Secret-Key'}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
              />
            </div>

            <div>
              <div className="flex justify-between mb-1">
                <label className="font-semibold text-slate-700">Webhook Secret (Opcional)</label>
                {config.hasWebhookSecret && (
                  <span className="text-[10px] text-emerald-600">Salva</span>
                )}
              </div>
              <input
                type="password"
                value={config.webhookSecret}
                onChange={(e) => setConfig({ ...config, webhookSecret: e.target.value })}
                placeholder="Segredo para validar webhook"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Validade SPEI (horas)</label>
              <input
                type="number"
                min={1}
                max={168}
                value={config.speiExpirationHours}
                onChange={(e) =>
                  setConfig({ ...config, speiExpirationHours: Number(e.target.value) || 24 })
                }
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Validade OXXO (horas)</label>
              <input
                type="number"
                min={1}
                max={336}
                value={config.oxxoExpirationHours}
                onChange={(e) =>
                  setConfig({ ...config, oxxoExpirationHours: Number(e.target.value) || 72 })
                }
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
            </div>
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">
              Mensagem automática de confirmação no WhatsApp (ao receber webhook de pago)
            </label>
            <textarea
              rows={2}
              value={config.paidConfirmationMessage}
              onChange={(e) => setConfig({ ...config, paidConfirmationMessage: e.target.value })}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
            />
            <p className="text-[10px] text-slate-400 mt-1">
              Variáveis disponíveis: <code>{'{{valor}}'}</code>, <code>{'{{referencia}}'}</code>,{' '}
              <code>{'{{clabe}}'}</code>, <code>{'{{metodo}}'}</code>.
            </p>
          </div>

          <div className="flex items-center justify-between pt-2">
            <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={config.autoNotifyWhatsapp}
                onChange={(e) => setConfig({ ...config, autoNotifyWhatsapp: e.target.checked })}
              />
              <span>Enviar confirmação automática no WhatsApp quando o pagamento for aprovado</span>
            </label>

            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2.5 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold rounded-lg flex items-center gap-2 cursor-pointer"
            >
              {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Salvar Configuração Xpag
            </button>
          </div>
        </form>

        {/* Webhook URL card */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 space-y-3 text-xs">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-blue-600" />
            Webhook de Confirmação Xpag Global
          </h3>
          <p className="text-slate-600">
            Configure esta URL no painel da Xpag Global para confirmar pagamentos SPEI e OXXO automaticamente neste workspace:
          </p>
          <div className="flex gap-2">
            <input
              readOnly
              value={config.webhookUrl || `${window.location.origin}/api/xpag/webhook/default`}
              className="flex-1 px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg font-mono text-xs"
            />
            <button
              type="button"
              onClick={() =>
                copyText(
                  config.webhookUrl || `${window.location.origin}/api/xpag/webhook/default`,
                  'xp_wh'
                )
              }
              className="px-3 py-2 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-lg font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              {copiedKey === 'xp_wh' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedKey === 'xp_wh' ? 'Copiado!' : 'Copiar'}</span>
            </button>
          </div>
        </div>

        {/* Test charge generator */}
        <div className="bg-white p-6 rounded-2xl border border-slate-200 space-y-4 text-xs">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Send className="w-4 h-4 text-emerald-600" />
            Testar Geração de SPEI ou OXXO
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Método</label>
              <select
                value={testMethod}
                onChange={(e) => setTestMethod(e.target.value as 'SPEI' | 'OXXO')}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
              >
                <option value="SPEI">SPEI (Transferência MX)</option>
                <option value="OXXO">OXXO (Boleto / Efectivo)</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Valor (MXN)</label>
              <input
                type="number"
                step="0.01"
                value={testAmount}
                onChange={(e) => setTestAmount(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">WhatsApp (opcional)</label>
              <input
                type="text"
                value={testPhone}
                onChange={(e) => setTestPhone(e.target.value)}
                placeholder="Ex: 5215512345678"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div className="flex items-end">
              <button
                type="button"
                onClick={handleGenerateTest}
                disabled={isTesting}
                className="w-full px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-lg flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {isTesting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                <span>Gerar {testMethod}</span>
              </button>
            </div>
          </div>

          {lastPayment && (
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5 font-mono text-[11px]">
              <div className="flex items-center justify-between">
                <span className="font-bold text-slate-900">
                  {lastPayment.method} — ${lastPayment.amount.toFixed(2)} MXN
                </span>
                <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] uppercase">
                  {lastPayment.environment} • {lastPayment.status}
                </span>
              </div>
              {lastPayment.clabe && <p>CLABE: {lastPayment.clabe} ({lastPayment.bankName})</p>}
              {lastPayment.reference && <p>Referência: {lastPayment.reference}</p>}
              {lastPayment.voucherUrl && <p>Voucher: {lastPayment.voucherUrl}</p>}
            </div>
          )}
        </div>

        {/* Payments list */}
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden text-xs">
          <div className="p-4 border-b border-slate-100 flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">
              Cobranças Geradas neste Ambiente ({payments.length})
            </h3>
            <button
              type="button"
              onClick={loadData}
              className="flex items-center gap-1 text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Atualizar</span>
            </button>
          </div>

          {payments.length === 0 ? (
            <div className="p-8 text-center text-slate-400">
              Nenhuma cobrança SPEI ou OXXO gerada ainda neste workspace. Adicione o bloco{' '}
              <strong>Pagamento México (Xpag)</strong> no Editor de Fluxo ou gere um teste acima.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                  <tr>
                    <th className="px-4 py-2.5">Método</th>
                    <th className="px-4 py-2.5">Cliente</th>
                    <th className="px-4 py-2.5">Valor</th>
                    <th className="px-4 py-2.5">CLABE / Referência</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {payments.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-semibold text-[10px] ${
                            p.method === 'OXXO'
                              ? 'bg-red-50 text-red-700 border border-red-200'
                              : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          }`}
                        >
                          {p.method === 'OXXO' ? <Store className="w-3 h-3" /> : <Landmark className="w-3 h-3" />}
                          {p.method}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px]">{p.phoneNumber}</td>
                      <td className="px-4 py-2.5 font-bold font-mono">${p.amount.toFixed(2)} MXN</td>
                      <td className="px-4 py-2.5 font-mono text-[11px]">{p.clabe || p.reference}</td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold uppercase ${
                            p.status === 'paid'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {p.status === 'paid' ? (
                            <CheckCircle2 className="w-3 h-3" />
                          ) : (
                            <Clock className="w-3 h-3" />
                          )}
                          {p.status}
                        </span>
                      </td>
                      <td className="px-4 py-2.5">
                        {p.status === 'pending' && p.environment === 'sandbox' ? (
                          <button
                            type="button"
                            onClick={() => handleSimulatePaid(p.id)}
                            className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-[10px] font-semibold cursor-pointer"
                          >
                            Simular Pago
                          </button>
                        ) : (
                          <span className="text-slate-400 text-[10px]">{p.environment}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
