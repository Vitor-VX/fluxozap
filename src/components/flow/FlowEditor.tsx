import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  ReactFlow,
  Controls,
  Background,
  applyNodeChanges,
  applyEdgeChanges,
  addEdge,
  Connection,
  Edge,
  Node,
  BackgroundVariant,
  Panel,
  ReactFlowInstance,
  XYPosition,
} from '@xyflow/react';
import { StartNode } from './StartNode';
import { TextNode } from './TextNode';
import { ImageNode } from './ImageNode';
import { DocumentNode } from './DocumentNode';
import { AudioNode } from './AudioNode';
import { VideoNode } from './VideoNode';
import { XPagPaymentNode } from './XPagPaymentNode';
import { WaitReplyNode } from './WaitReplyNode';
import { DelayNode } from './DelayNode';
import { ConditionNode } from './ConditionNode';
import { EndNode } from './EndNode';
import { NodeSidebar } from './NodeSidebar';
import { NodeConfigPanel } from './NodeConfigPanel';
import { NodeType, FlowNodeData } from '../../types/flow';
import { Save, Check, Download, Upload, RefreshCw, ZoomIn, ZoomOut, Maximize2 } from 'lucide-react';

interface FlowEditorProps {
  onFlowSaved?: () => void;
  accountId?: string;
  accountName?: string;
}

export const FlowEditor: React.FC<FlowEditorProps> = ({ onFlowSaved, accountId, accountName }) => {
  const [nodes, setNodes] = useState<Node[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [selectedNode, setSelectedNode] = useState<{
    id: string;
    type: string;
    data: FlowNodeData;
  } | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [flowNotice, setFlowNotice] = useState('');
  const [reactFlowInstance, setReactFlowInstance] = useState<ReactFlowInstance | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  // Define custom node types
  const nodeTypes = useMemo(
    () => ({
      start: StartNode,
      send_text: TextNode,
      send_image: ImageNode,
      send_document: DocumentNode,
      send_audio: AudioNode,
      send_video: VideoNode,
      xpag_payment: XPagPaymentNode,
      wait_reply: WaitReplyNode,
      delay: DelayNode,
      condition: ConditionNode,
      end: EndNode,
    }),
    []
  );

  // Load flow from backend
  const loadFlow = async () => {
    setIsLoading(true);
    try {
      const url = accountId ? `/api/flow?accountId=${encodeURIComponent(accountId)}` : '/api/flow';
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        const loadedNodes = (data.nodes || []).map((node: Node) => {
          if (node.type === 'start') {
            return {
              ...node,
              data: {
                ...node.data,
                triggerType: node.data?.triggerType || data.triggerType || 'all',
                triggerKeywords: node.data?.triggerKeywords || data.triggerKeywords || [],
              },
            };
          }
          return node;
        });
        setNodes(loadedNodes);
        const nodeTypeById = new Map(loadedNodes.map((node: Node) => [node.id, node.type]));
        setEdges((data.edges || []).map((edge: Edge) => ({
          ...edge,
          sourceHandle: edge.sourceHandle || (
            nodeTypeById.get(edge.source) === 'wait_reply' ? 'answered' :
            nodeTypeById.get(edge.source) === 'delay' ? 'completed' : edge.sourceHandle
          ),
          interactionWidth: edge.interactionWidth || 32,
        })));
      }
    } catch (err) {
      console.error('Error loading flow:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadFlow();
  }, [accountId]);

  const onNodesChange = useCallback(
    (changes: any) => setNodes((nds) => applyNodeChanges(changes, nds)),
    []
  );

  const onEdgesChange = useCallback(
    (changes: any) => setEdges((eds) => applyEdgeChanges(changes, eds)),
    []
  );

  const onConnect = useCallback(
    (connection: Connection) =>
      setEdges((eds) =>
        addEdge(
          {
            ...connection,
            animated: true,
            style: { stroke: '#10b981', strokeWidth: 2.5 },
          },
          eds
        )
      ),
    []
  );

  const onNodeClick = useCallback((_: any, node: Node) => {
    setSelectedNode({
      id: node.id,
      type: node.type || 'send_text',
      data: node.data as any,
    });
  }, []);

  const onPaneClick = useCallback(() => {
    setSelectedNode(null);
  }, []);

  // Preserve the editor shortcut from the stable version: right-clicking a
  // connection removes only that edge, never the connected nodes. The canvas
  // fallback handles clicks on the wider SVG hit area used by React Flow.
  const onEdgeContextMenu = useCallback((event: React.MouseEvent, edge: Edge) => {
    event.preventDefault();
    event.stopPropagation();
    setEdges((currentEdges) => currentEdges.filter((item) => item.id !== edge.id));
  }, []);

  const onCanvasContextMenu = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const edgeElement = target.closest('.react-flow__edge');
    const edgeId = edgeElement?.getAttribute('data-id');
    if (!edgeId) return;
    event.preventDefault();
    event.stopPropagation();
    setEdges((currentEdges) => currentEdges.filter((item) => item.id !== edgeId));
  }, []);

  // Add new node of specified type
  const handleAddNode = (type: NodeType, droppedPosition?: XYPosition) => {
    const id = `node_${type}_${Date.now()}`;
    // Position node around center
    const x = droppedPosition?.x ?? 350 + Math.random() * 80;
    const y = droppedPosition?.y ?? 200 + Math.random() * 80;

    let initialData: FlowNodeData = {
      label: 'Novo Bloco',
      type,
    };

    if (type === 'send_text') {
      initialData = {
        label: 'Mensagem de Texto',
        type,
        text: 'Olá! Como posso ajudar você hoje?',
      };
    } else if (type === 'send_image') {
      initialData = {
        label: 'Enviar Imagem',
        type,
        mediaUrl: 'https://images.unsplash.com/photo-1551836022-d5d88e9218df?w=800&auto=format&fit=crop',
        caption: 'Confira nossos destaques!',
      };
    } else if (type === 'send_audio') {
      initialData = {
        label: 'Enviar Áudio / Voz',
        type,
        mediaUrl: '',
        filename: 'mensagem_voz.mp3',
        durationStr: '0:18',
      };
    } else if (type === 'send_video') {
      initialData = {
        label: 'Enviar Vídeo',
        type,
        mediaUrl: '',
        filename: 'apresentacao.mp4',
        caption: 'Assista ao nosso vídeo explicativo!',
      };
    } else if (type === 'send_document') {
      initialData = {
        label: 'Enviar Documento',
        type,
        mediaUrl: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf',
        filename: 'apresentacao.pdf',
        caption: 'Documento informativo em PDF',
      };
    } else if (type === 'wait_reply') {
      initialData = {
        label: 'Aguardar Resposta',
        type,
        variableName: 'resposta',
        expectedType: 'text',
        placeholder: 'Aguardando o contato responder...',
        waitReplyTimeoutEnabled: false,
        waitReplyTimeoutValue: 15,
        waitReplyTimeoutUnit: 'minutes',
      };
    } else if (type === 'delay') {
      initialData = {
        label: 'Aguardar Tempo',
        type,
        delaySeconds: 2,
        delayMode: 'duration',
        delayValue: 2,
        delayUnit: 'seconds',
        delayUntil: '',
      };
    } else if (type === 'condition') {
      initialData = {
        label: 'Condição / Se',
        type,
        conditionVariable: 'resposta',
        conditionOperator: 'contains',
        conditionValue: 'sim',
      };
    } else if (type === 'xpag_payment') {
      initialData = {
        label: 'Pagamento México (Xpag)',
        type,
        xpagMethod: 'SPEI',
        xpagAmount: '499.00',
        xpagDescription: 'Pedido via WhatsApp',
        xpagMethodVariable: 'metodo_pagamento',
      };
    }

    if (type !== 'delay' && type !== 'end' && type !== 'start') {
      initialData = {
        ...initialData,
        nextDelayEnabled: false,
        nextDelayValue: 1,
        nextDelayUnit: 'seconds',
      };
    }

    const newNode: Node = {
      id,
      type,
      position: { x, y },
      data: initialData as any,
    };

    setNodes((prev) => [...prev, newNode]);
    setSelectedNode({ id, type, data: initialData });
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    const type = event.dataTransfer.getData('application/reactflow') as NodeType;
    if (!type || !reactFlowInstance) return;
    handleAddNode(type, reactFlowInstance.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
  };

  // Update node data from properties panel
  const handleUpdateNodeData = (nodeId: string, newData: Partial<FlowNodeData>) => {
    setNodes((prev) =>
      prev.map((node) => {
        if (node.id === nodeId) {
          const updated = { ...node.data, ...newData };
          if (selectedNode && selectedNode.id === nodeId) {
            setSelectedNode({
              ...selectedNode,
              data: updated as FlowNodeData,
            });
          }
          return { ...node, data: updated };
        }
        return node;
      })
    );
  };

  // Delete node
  const handleDeleteNode = (nodeId: string) => {
    setNodes((prev) => prev.filter((n) => n.id !== nodeId));
    setEdges((prev) => prev.filter((e) => e.source !== nodeId && e.target !== nodeId));
    if (selectedNode?.id === nodeId) {
      setSelectedNode(null);
    }
  };

  // Save flow to backend
  const handleSaveFlow = async () => {
    setIsSaving(true);
    setSaveSuccess(false);

    try {
      const startNode = nodes.find((n) => n.type === 'start');
      const triggerType = startNode?.data?.triggerType || 'all';
      const triggerKeywords = startNode?.data?.triggerKeywords || [];

      const saveUrl = accountId ? `/api/flow?accountId=${encodeURIComponent(accountId)}` : '/api/flow';
      const res = await fetch(saveUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: accountId ? `flow_${accountId}` : 'flow_main',
          name: accountName ? `Fluxo - ${accountName}` : 'Fluxo WhatsApp',
          description: 'Fluxo de automação oficial',
          triggerType,
          triggerKeywords,
          nodes,
          edges,
        }),
      });
      if (res.ok) {
        setSaveSuccess(true);
        if (onFlowSaved) onFlowSaved();
        setTimeout(() => setSaveSuccess(false), 2500);
      }
    } catch (err) {
      console.error('Error saving flow:', err);
    } finally {
      setIsSaving(false);
    }
  };

  const handleExportFlow = () => {
    const startNode = nodes.find((n) => n.type === 'start');
    const flow = {
      format: 'fluxozap-flow',
      version: 1,
      exportedAt: new Date().toISOString(),
      id: accountId ? `flow_${accountId}` : 'flow_main',
      name: accountName ? `Fluxo - ${accountName}` : 'Fluxo WhatsApp',
      triggerType: startNode?.data?.triggerType || 'all',
      triggerKeywords: startNode?.data?.triggerKeywords || [],
      nodes,
      edges,
    };
    const blob = new Blob([JSON.stringify(flow, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(accountName || 'fluxozap-fluxo').replace(/[^a-z0-9_-]+/gi, '-').toLowerCase()}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setFlowNotice('Funil exportado em JSON.');
    window.setTimeout(() => setFlowNotice(''), 2500);
  };

  const handleImportFlow = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error('O arquivo do funil excede o limite de 5 MB.');
      const parsed = JSON.parse(await file.text());
      const imported = parsed?.flow && typeof parsed.flow === 'object' ? parsed.flow : parsed;
      if (!Array.isArray(imported?.nodes) || !Array.isArray(imported?.edges)) {
        throw new Error('JSON inválido. O arquivo precisa conter os arrays "nodes" e "edges".');
      }
      const validNodes = imported.nodes.every((node: any) => node && typeof node.id === 'string' && typeof node.type === 'string');
      const validEdges = imported.edges.every((edge: any) => edge && typeof edge.source === 'string' && typeof edge.target === 'string');
      if (!validNodes || !validEdges) throw new Error('O arquivo contém nós ou conexões inválidos.');
      setNodes(imported.nodes);
      setEdges(imported.edges);
      setSelectedNode(null);
      setFlowNotice('Funil importado. Clique em “Salvar Fluxo” para gravá-lo nesta linha.');
      window.setTimeout(() => setFlowNotice(''), 6000);
    } catch (error: any) {
      setFlowNotice(error.message || 'Não foi possível importar o funil.');
      window.setTimeout(() => setFlowNotice(''), 6000);
    }
  };

  return (
    <div className="flex h-full w-full bg-slate-50 relative overflow-hidden">
      {/* Sidebar toolbox with available node types */}
      <NodeSidebar onAddNode={handleAddNode} />

      {/* Main React Flow Canvas */}
      <div className="flex-1 h-full relative" onDragOver={handleDragOver} onDrop={handleDrop} onContextMenu={onCanvasContextMenu}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeClick={onNodeClick}
          onEdgeContextMenu={onEdgeContextMenu}
          onPaneClick={onPaneClick}
          onInit={setReactFlowInstance}
          fitView
          className="bg-slate-50/80"
        >
          <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} color="#cbd5e1" />
          <Controls showInteractive={false} className="!bg-white !border !border-slate-200 !shadow-sm !rounded-lg" />

          {/* Floating Action Controls */}
          <Panel position="top-right" className="flex items-center gap-2 m-4">
            <input ref={importInputRef} type="file" accept="application/json,.json" onChange={handleImportFlow} className="hidden" />
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 shadow-xs cursor-pointer"
              title="Importar funil JSON"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Importar</span>
            </button>
            <button
              type="button"
              onClick={handleExportFlow}
              className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 shadow-xs cursor-pointer"
              title="Exportar funil JSON"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar</span>
            </button>
            <button
              type="button"
              onClick={handleSaveFlow}
              disabled={isSaving}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold shadow-xs cursor-pointer transition-all ${
                saveSuccess
                  ? 'bg-emerald-600 text-white'
                  : 'bg-slate-900 hover:bg-slate-800 text-white'
              }`}
            >
              {saveSuccess ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>Fluxo Salvo!</span>
                </>
              ) : (
                <>
                  <Save className={`w-3.5 h-3.5 ${isSaving ? 'animate-spin' : ''}`} />
                  <span>Salvar Fluxo</span>
                </>
              )}
            </button>
            {flowNotice && (
              <span className="absolute right-0 top-full mt-2 max-w-xs rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px] font-medium text-slate-700 shadow-lg">
                {flowNotice}
              </span>
            )}
          </Panel>
        </ReactFlow>
      </div>

      {/* Node Properties Panel (shows when a node is clicked) */}
      {selectedNode && (
        <NodeConfigPanel
          selectedNode={selectedNode}
          onUpdateData={handleUpdateNodeData}
          onDeleteNode={handleDeleteNode}
          onClose={() => setSelectedNode(null)}
        />
      )}
    </div>
  );
};
