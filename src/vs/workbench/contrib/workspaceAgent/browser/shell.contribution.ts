/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createStyleSheet } from '../../../../base/browser/domStylesheets.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { ViewContainerLocation } from '../../../common/views.js';
import { gettingStartedInputTypeId } from '../../welcomeGettingStarted/browser/gettingStartedInput.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { WebviewInput } from '../../webviewPanel/browser/webviewEditorInput.js';
import { GroupsArrangement, GroupsOrder, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../services/panecomposite/browser/panecomposite.js';
import { IStatusbarService } from '../../../services/statusbar/browser/statusbar.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { TerminalLocation } from '../../../../platform/terminal/common/terminal.js';
import { ITerminalService } from '../../terminal/browser/terminal.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';

const FILES = 'workbench.view.explorer';
const SCM = 'workbench.view.scm';
const VIEWER = 'workbench.view.extension.wa-visualizador';
const TERMINAL = 'terminal';
const PROBLEMS = 'workbench.panel.markers';
const CHAT = 'workbench.view.extension.wa-chat';
/** Galeria nativa do Code-OSS (Marketplace Microsoft) — fora da faixa. */
const NATIVE_EXTENSIONS = 'workbench.view.extensions';
/** Galeria Open VSX desta IDE. */
const EXTENSIONS = 'workbench.view.extension.wa-extensoes';
const RAIL = [
	FILES,
	VIEWER,
	SCM,
	TERMINAL,
	'workbench.view.extension.wa-logs',
	EXTENSIONS,
	'workbench.view.extension.wa-configuracoes',
];
/** Painéis da faixa que trazem o próprio título dentro da página, como no desenho. */
const UNTITLED = new Set(RAIL.filter(id => id.startsWith('workbench.view.extension.wa-')));
/** Arquivos mostra só a árvore. */
const FILES_HIDDEN_VIEWS = ['outline', 'timeline'];
/** A barra azul do desenho tem checkout, problemas, linha, recuo, codificação, fim de linha e linguagem. */
const STATUS_HIDDEN = ['status.host', 'chat.statusBarEntry', 'status.windowZoom', 'status.notifications'];
/** Ícone do Visualizador na faixa (topo da sidebar ou rail vertical legado). */
const VIEWER_ICON = [
	'.part.sidebar .composite-bar .action-item:has(> .action-label.codicon-preview)',
	'.part.activitybar .action-item:has(> .action-label.codicon-preview)',
].join(', ');
const ACTIVITY_PINS = 'workbench.activity.pinnedViewlets2';
const AUXILIARY_PINS = 'workbench.auxiliarybar.pinnedPanels';
/** Altura da faixa horizontal de ícones no topo da metade esquerda. */
const RAIL_TOP_PX = 35;
/** `workspaceAgent.rightHalf` (gravado pela extensão do workspace): o que ocupa a metade direita. */
const RIGHT_HALF = 'workspaceAgent.rightHalf';
/** Modo do espaço com a extensão do Claude: a metade direita é um grupo de editor, não a barra auxiliar. */
const CLAUDE_EDITOR = 'claudeEditor';
/** Fim do `viewType` da aba do chat da extensão do Claude Code (`mainThreadWebview-…claudeVSCodePanel`). */
const CLAUDE_PANEL = 'claudeVSCodePanel';

/**
 * A janela do Início usa `<raiz>/inicio/editor` como `--user-data-dir`; o `User` dele é o diretório
 * de dados do usuário. É a mesma regra de `lobbyWindow()` na extensão do workspace-agent.
 */
function isLobbyWindow(userRoamingDataHome: string): boolean {
	return /\/inicio\/editor\/User\/?$/.test(userRoamingDataHome.replace(/\\/g, '/'));
}

/**
 * A faixa e as duas metades de `docs/design/editor.html`.
 * O chat fica na barra auxiliar. A outra metade mostra um painel inteiro por vez.
 * A faixa de ícones fica no topo da metade esquerda (como no Cursor).
 * Arquivos e Source Control não dividem a metade com o editor: abrir um arquivo leva ao Visualizador.
 */
export class WorkspaceAgentShellContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.workspaceAgentShell';

	private ready = false;
	private ensuringTerminal = false;
	/** Última disposição dos dois grupos do editor (`claudeEditor`), para não refazer a cada layout. */
	private arrangedGroups = '';

	constructor(
		@IExtensionService extensionService: IExtensionService,
		@IPaneCompositePartService private readonly panes: IPaneCompositePartService,
		@IViewDescriptorService private readonly views: IViewDescriptorService,
		@IWorkbenchLayoutService private readonly layout: IWorkbenchLayoutService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IEditorService private readonly editors: IEditorService,
		@IEditorGroupsService private readonly groups: IEditorGroupsService,
		@IStorageService private readonly storage: IStorageService,
		@IStatusbarService private readonly statusbar: IStatusbarService,
		@ITerminalService private readonly terminal: ITerminalService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
	) {
		super();
		if (isLobbyWindow(environmentService.userRoamingDataHome.path)) {
			// O Início é uma página só: sem as duas metades, sem a faixa e sem o chat.
			void this.holdLobby();
			return;
		}
		const style = createStyleSheet();
		style.textContent = [
			/* Cobre o flash do layout padrão até o shell dividido estar pronto. */
			'html.wa-booting { background-color: #1e1e1e; }',
			'html.wa-booting .monaco-workbench { opacity: 0 !important; }',
			/* Spin proporcional à janela (vmin), com piso e teto. */
			'html.wa-booting::after {',
			'\tcontent: "";',
			'\tposition: fixed;',
			'\tinset: 0;',
			'\tmargin: auto;',
			'\tbox-sizing: border-box;',
			'\twidth: clamp(24px, 4.5vmin, 48px);',
			'\theight: clamp(24px, 4.5vmin, 48px);',
			'\tborder: clamp(2px, 0.4vmin, 3px) solid #cccccc;',
			'\tborder-right-color: transparent;',
			'\tborder-radius: 50%;',
			'\tanimation: wa-boot-spin 0.75s linear infinite;',
			'\tpointer-events: none;',
			'\tz-index: 100000;',
			'}',
			'@keyframes wa-boot-spin { to { transform: rotate(360deg); } }',
			/* claudeEditor: a faixa de ícones cobre só a metade esquerda; o grupo do Claude sobe até o topo. */
			'.monaco-workbench.wa-viewer.wa-claude .part.editor > .content { padding-top: 0 !important; }',
			`.monaco-workbench.wa-viewer.wa-claude .part.editor > .content > .grid-view-container > .monaco-grid-view > .monaco-grid-branch-node > .monaco-split-view2.horizontal > .monaco-scrollable-element > .split-view-container > .split-view-view:first-child > .editor-group-container { padding-top: ${RAIL_TOP_PX}px; box-sizing: border-box; }`,
			'.monaco-workbench .part.auxiliarybar > .title { display: none; }',
			'.monaco-workbench .part.auxiliarybar > .header { display: none; }',
			'.monaco-workbench .part.sidebar.wa-untitled > .title { display: none; }',
			/* Ícones da faixa centralizados na metade esquerda. */
			'.monaco-workbench .part.sidebar > .header { display: flex; justify-content: center; }',
			'.monaco-workbench .part.sidebar > .header > .composite-bar-container { flex: 0 1 auto; justify-content: center; }',
			'.monaco-workbench .part.sidebar > .header .composite-bar .monaco-action-bar { width: 100%; }',
			'.monaco-workbench .part.sidebar > .header .composite-bar .monaco-action-bar .actions-container { justify-content: center; }',
			/* Visualizador: editor com largura real; faixa overlay no topo (coords da viewport). */
			`.monaco-workbench.wa-viewer .part.sidebar.wa-viewer-rail {`,
			`\tposition: fixed !important;`,
			`\ttop: var(--wa-rail-top, 0px) !important;`,
			`\tleft: var(--wa-rail-left, 0px) !important;`,
			`\twidth: var(--wa-left-px, 50%) !important;`,
			`\theight: ${RAIL_TOP_PX}px !important;`,
			`\tmin-width: 0 !important;`,
			`\tvisibility: visible !important;`,
			`\tdisplay: flex !important;`,
			`\tflex-direction: column !important;`,
			`\tz-index: 30;`,
			`\toverflow: hidden;`,
			`\tpointer-events: auto;`,
			`\tbackground-color: var(--vscode-activityBarTop-background, var(--vscode-sideBar-background));`,
			`}`,
			`.monaco-workbench.wa-viewer .part.sidebar.wa-viewer-rail > .content { display: none !important; }`,
			`.monaco-workbench.wa-viewer .part.sidebar.wa-viewer-rail > .title { display: none !important; }`,
			`.monaco-workbench.wa-viewer .part.sidebar.wa-viewer-rail > .header {`,
			`\tdisplay: flex !important;`,
			`\theight: ${RAIL_TOP_PX}px !important;`,
			`\tmin-height: ${RAIL_TOP_PX}px !important;`,
			`\tborder-bottom: none !important;`,
			`}`,
			/* Empurra o conteúdo do editor, sem mexer no retângulo do part no grid. */
			`.monaco-workbench.wa-viewer .part.editor > .content {`,
			`\tpadding-top: ${RAIL_TOP_PX}px !important;`,
			`\tbox-sizing: border-box !important;`,
			`}`,
		].join('\n');
		this._register({ dispose: () => style.remove() });
		this.beginBootCover();
		this.applySettings();
		this._register(this.panes.onDidPaneCompositeOpen(event => this.onOpen(event.composite.getId(), event.viewContainerLocation)));
		this._register(this.editors.onWillOpenEditor(event => {
			// A aba do Claude abre no grupo dela, na metade direita: não leva ao Visualizador.
			if (this.ready && event.editor.typeId !== gettingStartedInputTypeId && !this.isClaudeTab(event.editor)) {
				this.showViewer();
			}
		}));
		this._register(this.groups.onDidAddGroup(() => this.balance()));
		this._register(this.groups.onDidRemoveGroup(() => this.balance()));
		this._register(this.groups.onDidActivateGroup(() => this.keepClaudeAlone()));
		this._register(this.groups.onDidChangeGroupMaximized(() => this.keepClaudeAlone()));
		this._register(this.layout.onDidChangePartVisibility(event => {
			if (event.partId === Parts.AUXILIARYBAR_PART && !event.visible && !this.claudeEditor) {
				this.layout.setPartHidden(false, Parts.AUXILIARYBAR_PART);
			}
			if (this.layout.isAuxiliaryBarMaximized()) {
				this.layout.setAuxiliaryBarMaximized(false);
			}
		}));
		this._register(this.layout.onDidChangeAuxiliaryBarMaximized(() => {
			if (this.layout.isAuxiliaryBarMaximized()) {
				this.layout.setAuxiliaryBarMaximized(false);
			}
		}));
		this._register(this.layout.onDidLayoutMainContainer(() => {
			this.balance();
			if (this.layout.getContainer(mainWindow)?.classList.contains('wa-viewer')) {
				this.placeRail();
			}
		}));
		this._register(this.terminal.onDidChangeInstances(() => this.ensureTerminalAlive()));
		void this.boot(extensionService);
	}

	/** Refaz o maximizar do grupo do Claude depois de um evento de grupo (só `claudeEditor` e com painel aberto). */
	private keepClaudeAlone(): void {
		if (this.ready && this.claudeEditor && !this.layout.getContainer(mainWindow)?.classList.contains('wa-viewer')) {
			this.arrangeClaudeGroups(false);
		}
	}

	/** Modo `claudeEditor`: sem barra auxiliar, o editor na largura toda com o grupo do Claude à direita. */
	private get claudeEditor(): boolean {
		return this.configuration.getValue(RIGHT_HALF) === CLAUDE_EDITOR;
	}

	/** Só no modo `claudeEditor`: aba do chat da extensão do Claude. */
	private isClaudeTab(editor: EditorInput): boolean {
		return this.claudeEditor && editor instanceof WebviewInput && editor.viewType.endsWith(CLAUDE_PANEL);
	}

	/**
	 * Mantém fechadas as barras que o layout salvo possa ter reaberto, para a página do Início
	 * ocupar a janela inteira. Não reabre a barra auxiliar, ao contrário do shell das duas metades.
	 */
	private async holdLobby(): Promise<void> {
		await this.layout.whenRestored;
		this.layout.setPartHidden(true, Parts.AUXILIARYBAR_PART);
		this.layout.setPartHidden(true, Parts.SIDEBAR_PART);
		this.layout.setPartHidden(true, Parts.PANEL_PART);
		this.layout.setPartHidden(true, Parts.CHAT_PART);
	}

	/** Settings cedo (antes do restore) + splash até o layout dividido existir; sem setTimeout artificial. */
	private async boot(extensionService: IExtensionService): Promise<void> {
		try {
			this.applySettings();
			await this.layout.whenRestored;
			this.applySettings();
			await extensionService.whenInstalledExtensionsRegistered();
			this.arrange();
			// Um frame depois: layouts nomeados às vezes reescrevem a faixa no restore.
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
			this.pinRail();
			this.balance();
		} finally {
			this.endBootCover();
		}
	}

	private beginBootCover(): void {
		mainWindow.document.documentElement.classList.add('wa-booting');
	}

	private endBootCover(): void {
		mainWindow.document.documentElement.classList.remove('wa-booting');
	}

	private applySettings(): void {
		void this.configuration.updateValue('workbench.experimental.modernUI', false);
		void this.configuration.updateValue('workbench.activityBar.location', 'top');
		void this.configuration.updateValue('workbench.startupEditor', 'none');
		void this.configuration.updateValue('workbench.welcomePage.experimentalOnboarding', false);
		void this.configuration.updateValue('chat.agentsControl.enabled', 'hidden');
		/* Na faixa, fechar o último terminal não pode fechar a aba Terminal. */
		void this.configuration.updateValue('terminal.integrated.hideOnLastClosed', false);
	}

	/**
	 * Com a aba Terminal aberta, se não restar nenhuma instância, abre uma nova.
	 * Evita metade esquerda em branco (sem welcome quando há process support).
	 */
	private ensureTerminalAlive(): void {
		if (!this.ready || this.ensuringTerminal || this.terminal.instances.length > 0) {
			return;
		}
		const active = this.panes.getActivePaneComposite(ViewContainerLocation.Sidebar)?.getId();
		if (active !== TERMINAL) {
			return;
		}
		this.ensuringTerminal = true;
		void this.terminal.createTerminal({ location: TerminalLocation.Panel }).finally(() => {
			this.ensuringTerminal = false;
		});
	}

	private arrange(): void {
		this.applySettings();

		const terminal = this.views.getViewContainerById(TERMINAL);
		if (terminal && this.views.getViewContainerLocation(terminal) !== ViewContainerLocation.Sidebar) {
			this.views.moveViewContainerToLocation(terminal, ViewContainerLocation.Sidebar, 3, 'workspace-agent');
		}

		this.layout.setPartHidden(true, Parts.CHAT_PART);
		this.layout.setPartHidden(true, Parts.PANEL_PART);
		if (this.claudeEditor) {
			this.layout.setPartHidden(true, Parts.AUXILIARYBAR_PART);
			this.layout.getContainer(mainWindow)?.classList.add('wa-claude');
		} else {
			this.layout.setPartHidden(false, Parts.AUXILIARYBAR_PART);
		}
		for (const id of RAIL) {
			const container = this.views.getViewContainerById(id);
			if (container && this.views.getViewContainerLocation(container) !== ViewContainerLocation.Sidebar) {
				this.views.moveViewContainerToLocation(container, ViewContainerLocation.Sidebar, undefined, 'workspace-agent');
			}
		}
		this.hideNativeExtensions();
		this.pinRail();
		this.trimFiles();
		this.trimStatus();

		if (!this.claudeEditor) {
			void this.panes.openPaneComposite(CHAT, ViewContainerLocation.AuxiliaryBar, false);
		}
		void this.panes.openPaneComposite(FILES, ViewContainerLocation.Sidebar, false);
		this.showPane(FILES);
		void this.closeWelcome();
		this.ready = true;
	}

	/**
	 * Tira a Extensions nativa da faixa (Marketplace Microsoft não entra neste fork)
	 * e deixa só a galeria Open VSX (`wa-extensoes`).
	 */
	private hideNativeExtensions(): void {
		const container = this.views.getViewContainerById(NATIVE_EXTENSIONS);
		if (container && this.views.getViewContainerLocation(container) !== ViewContainerLocation.Panel) {
			this.views.moveViewContainerToLocation(container, ViewContainerLocation.Panel, undefined, 'workspace-agent');
		}
	}

	private trimFiles(): void {
		const explorer = this.views.getViewContainerById(FILES);
		if (!explorer) {
			return;
		}
		const model = this.views.getViewContainerModel(explorer);
		for (const id of FILES_HIDDEN_VIEWS) {
			if (model.isVisible(id)) {
				model.setVisible(id, false);
			}
		}
	}

	private trimStatus(): void {
		for (const id of STATUS_HIDDEN) {
			if (this.statusbar.isEntryVisible(id)) {
				this.statusbar.updateEntryVisibility(id, false);
			}
		}
	}

	/** Nos painéis com título na página, o título da faixa some e o conteúdo ocupa a altura toda. */
	private markTitle(id: string | undefined): void {
		this.layout.getContainer(mainWindow, Parts.SIDEBAR_PART)?.classList.toggle('wa-untitled', !!id && UNTITLED.has(id));
	}

	private markViewer(on: boolean): void {
		mainWindow.document.querySelector(VIEWER_ICON)?.classList.toggle('checked', on);
	}

	private onOpen(id: string, location: ViewContainerLocation): void {
		if (location === ViewContainerLocation.AuxiliaryBar) {
			return;
		}
		// Ctrl+Shift+X / menu Extensões nativa → galeria Open VSX.
		if (id === NATIVE_EXTENSIONS) {
			this.hideNativeExtensions();
			void this.panes.openPaneComposite(EXTENSIONS, ViewContainerLocation.Sidebar, true);
			return;
		}
		if (location === ViewContainerLocation.Sidebar) {
			this.markTitle(id);
		}
		if (id === PROBLEMS) {
			const container = this.views.getViewContainerById(PROBLEMS);
			if (container && this.views.getViewContainerLocation(container) !== ViewContainerLocation.Sidebar) {
				this.views.moveViewContainerToLocation(container, ViewContainerLocation.Sidebar, undefined, 'workspace-agent');
			}
			if (location !== ViewContainerLocation.Sidebar) {
				void this.panes.openPaneComposite(PROBLEMS, ViewContainerLocation.Sidebar, true);
			}
			this.showPane(PROBLEMS);
			return;
		}
		// claudeEditor: painéis fora da RAIL (Search, Run) também saem do Visualizador (editor largo, sidebar de largura 0).
		if (location !== ViewContainerLocation.Sidebar || (!RAIL.includes(id) && !this.claudeEditor)) {
			return;
		}
		this.showPane(id);
	}

	/**
	 * Painéis: só a sidebar (com faixa no topo). Visualizador: editor com largura real
	 * na metade esquerda + faixa overlay no topo (como no Cursor: editor sempre com layout).
	 */
	private showPane(id: string): void {
		const viewer = id === VIEWER;
		this.layout.setPartHidden(true, Parts.PANEL_PART);
		if (this.claudeEditor) {
			// claudeEditor: sem barra auxiliar, e a parte do editor guarda o grupo do Claude e nunca some.
			this.layout.setPartHidden(true, Parts.AUXILIARYBAR_PART);
			this.layout.setPartHidden(false, Parts.EDITOR_PART);
		} else {
			this.layout.setPartHidden(false, Parts.AUXILIARYBAR_PART);
			this.layout.setPartHidden(!viewer, Parts.EDITOR_PART);
		}
		this.layout.setPartHidden(false, Parts.SIDEBAR_PART);
		this.markViewer(viewer);
		this.markViewerRail(viewer);
		this.balance();
		if (id === TERMINAL) {
			this.ensureTerminalAlive();
		}
	}

	private showViewer(): void {
		if (
			this.layout.isVisible(Parts.EDITOR_PART, mainWindow)
			&& this.layout.getContainer(mainWindow)?.classList.contains('wa-viewer')
		) {
			return;
		}
		void this.panes.openPaneComposite(VIEWER, ViewContainerLocation.Sidebar, false);
	}

	/** O chat fica com metade da linha de conteúdo. A esquerda (sidebar ou editor) fica com a outra. */
	private balance(): void {
		if (this.claudeEditor) {
			this.balanceClaudeEditor();
			return;
		}
		const sideOn = this.layout.isVisible(Parts.SIDEBAR_PART);
		const editorOn = this.layout.isVisible(Parts.EDITOR_PART, mainWindow);
		const side = this.layout.getSize(Parts.SIDEBAR_PART);
		const editor = this.layout.getSize(Parts.EDITOR_PART);
		const auxiliary = this.layout.getSize(Parts.AUXILIARYBAR_PART);
		const stacked = sideOn && editorOn;
		// Largura da linha de conteúdo (faixa no topo: sem os 48px da rail vertical).
		const contentWidth = Math.max(0, this.layout.mainContainerDimension.width);
		if (contentWidth <= 0) {
			return;
		}
		const half = Math.max(280, Math.round(contentWidth / 2));
		const leftWidth = contentWidth - half;
		this.layout.setSize(Parts.AUXILIARYBAR_PART, { width: half, height: auxiliary.height });
		const shell = this.layout.getContainer(mainWindow);
		shell?.style.setProperty('--wa-left-px', `${leftWidth}px`);
		if (stacked) {
			// Editor com largura real (arquivo desenha); sidebar 0 no grid só hospeda a faixa.
			this.layout.setSize(Parts.SIDEBAR_PART, { width: 0, height: side.height });
			this.layout.setSize(Parts.EDITOR_PART, { width: leftWidth, height: editor.height });
			mainWindow.requestAnimationFrame(() => this.placeRail());
			return;
		}
		if (sideOn && !editorOn) {
			this.layout.setSize(Parts.SIDEBAR_PART, { width: leftWidth, height: side.height });
		} else if (editorOn && !sideOn) {
			this.layout.setSize(Parts.EDITOR_PART, { width: leftWidth, height: editor.height });
		}
	}

	/**
	 * Modo `claudeEditor`: sem barra auxiliar. No Visualizador o editor tem a largura toda, com dois grupos 50/50
	 * (Visualizador à esquerda, Claude à direita). Com outro painel aberto, o painel fica com a metade esquerda e o
	 * editor com a direita, onde só o grupo do Claude aparece (o da esquerda encolhe a zero).
	 */
	private balanceClaudeEditor(): void {
		const contentWidth = Math.max(0, this.layout.mainContainerDimension.width);
		if (contentWidth <= 0) {
			return;
		}
		const shell = this.layout.getContainer(mainWindow);
		const viewer = !!shell?.classList.contains('wa-viewer');
		const half = Math.max(280, Math.round(contentWidth / 2));
		const leftWidth = contentWidth - half;
		const side = this.layout.getSize(Parts.SIDEBAR_PART);
		const editor = this.layout.getSize(Parts.EDITOR_PART);
		shell?.style.setProperty('--wa-left-px', `${leftWidth}px`);
		if (this.layout.isVisible(Parts.SIDEBAR_PART)) {
			this.layout.setSize(Parts.SIDEBAR_PART, { width: viewer ? 0 : leftWidth, height: side.height });
		}
		this.layout.setSize(Parts.EDITOR_PART, { width: viewer ? contentWidth : half, height: editor.height });
		this.arrangeClaudeGroups(viewer);
		if (viewer) {
			mainWindow.requestAnimationFrame(() => this.placeRail());
		}
	}

	/**
	 * Com um painel da faixa aberto, o grupo do Claude fica maximizado (o da esquerda some). Ativar o grupo da
	 * esquerda desfaz o maximizar, então isso é refeito sempre que falta. No Visualizador, os 2 grupos voltam
	 * a 50/50 só quando o modo ou a quantidade de grupos muda (não desfaz o redimensionar da pessoa).
	 */
	private arrangeClaudeGroups(viewer: boolean): void {
		const all = this.groups.getGroups(GroupsOrder.GRID_APPEARANCE);
		const key = `${viewer}:${all.length}`;
		const changed = key !== this.arrangedGroups;
		this.arrangedGroups = key;
		if (all.length < 2) {
			return;
		}
		if (viewer) {
			if (changed) {
				if (this.groups.mainPart.hasMaximizedGroup()) {
					this.groups.toggleMaximizeGroup();
				}
				this.groups.arrangeGroups(GroupsArrangement.EVEN);
			}
		} else if (!this.groups.mainPart.hasMaximizedGroup()) {
			const claude = all.find(group => group.editors.some(editor => this.isClaudeTab(editor))) ?? all[all.length - 1];
			this.groups.arrangeGroups(GroupsArrangement.MAXIMIZE, claude);
		}
	}

	/**
	 * Alinha a faixa ao retângulo do editor. Se o editor ainda não tem largura (layout a meio),
	 * tenta de novo nos próximos frames — evita a faixa sumir por early-return.
	 * A largura para a composite bar já vem de --wa-left-px (balance) + layout da sidebar.
	 */
	private placeRail(attempt = 0): void {
		const shell = this.layout.getContainer(mainWindow);
		const editorEl = this.layout.getContainer(mainWindow, Parts.EDITOR_PART);
		if (!shell?.classList.contains('wa-viewer') || !editorEl) {
			return;
		}
		const box = editorEl.getBoundingClientRect();
		if (box.width <= 0) {
			if (attempt < 12) {
				mainWindow.requestAnimationFrame(() => this.placeRail(attempt + 1));
			}
			return;
		}
		// claudeEditor: o editor tem a largura toda e a faixa cobre só a metade esquerda.
		const width = this.claudeEditor ? Math.floor(box.width / 2) : Math.round(box.width);
		shell.style.setProperty('--wa-left-px', `${width}px`);
		shell.style.setProperty('--wa-rail-left', `${Math.round(box.left)}px`);
		shell.style.setProperty('--wa-rail-top', `${Math.round(box.top)}px`);
	}

	private markViewerRail(on: boolean): void {
		const shell = this.layout.getContainer(mainWindow);
		shell?.classList.toggle('wa-viewer', on);
		const side = this.layout.getContainer(mainWindow, Parts.SIDEBAR_PART);
		side?.classList.toggle('wa-viewer-rail', on);
		if (on) {
			mainWindow.requestAnimationFrame(() => this.placeRail());
		}
	}

	/**
	 * Sincroniza a faixa sem apagar a escolha da pessoa.
	 * Respeita pinned/visível/ordem salvos; só garante o núcleo presente e Configurações no fim.
	 * Extras: apenas views de extensão (evita Busca/Debug do layout padrão voltarem sozinhos).
	 */
	private pinRail(): void {
		const sidebar = this.views.getViewContainersByLocation(ViewContainerLocation.Sidebar).map(container => container.id);
		const auxiliary = this.views.getViewContainersByLocation(ViewContainerLocation.AuxiliaryBar).map(container => container.id);
		const settings = RAIL[RAIL.length - 1];
		const core = RAIL.slice(0, -1).filter(id => sidebar.includes(id));
		const previous = this.readPins(ACTIVITY_PINS);
		const windowPins = this.panes.getPinnedViewContainers(ViewContainerLocation.Sidebar);
		const seed = this.pickRailSeed(previous, windowPins, core);
		const byId = new Map<string, { id: string; pinned: boolean; visible: boolean }>();
		for (const item of seed) {
			byId.set(item.id, {
				id: item.id,
				pinned: item.pinned !== false,
				visible: item.visible !== false,
			});
		}
		const ordered: string[] = [];
		for (const item of seed) {
			if (item.id === settings || !sidebar.includes(item.id) || ordered.includes(item.id)) {
				continue;
			}
			if (!RAIL.includes(item.id) && !item.id.startsWith('workbench.view.extension.')) {
				continue;
			}
			ordered.push(item.id);
		}
		for (const id of core) {
			if (ordered.includes(id)) {
				continue;
			}
			ordered.splice(this.coreInsertIndex(ordered, id, core), 0, id);
			if (!byId.has(id)) {
				byId.set(id, { id, pinned: true, visible: true });
			}
		}
		for (const pin of windowPins) {
			if (
				!sidebar.includes(pin.id)
				|| RAIL.includes(pin.id)
				|| pin.id === settings
				|| pin.id === NATIVE_EXTENSIONS
				|| !pin.id.startsWith('workbench.view.extension.')
				|| pin.pinned === false
				|| ordered.includes(pin.id)
			) {
				continue;
			}
			ordered.push(pin.id);
			byId.set(pin.id, { id: pin.id, pinned: true, visible: pin.visible !== false });
		}
		if (sidebar.includes(settings)) {
			ordered.push(settings);
			if (!byId.has(settings)) {
				byId.set(settings, { id: settings, pinned: true, visible: true });
			}
		}
		const rail = ordered.map((id, index) => {
			const state = byId.get(id) ?? { id, pinned: true, visible: true };
			return { id, pinned: state.pinned, visible: state.visible, order: index };
		});
		const chat = [
			...auxiliary.filter(id => id === CHAT),
			...auxiliary.filter(id => id !== CHAT),
		];
		this.storePins(ACTIVITY_PINS, rail);
		this.storePins(AUXILIARY_PINS, chat.map((id, index) => ({
			id,
			pinned: id === CHAT,
			visible: id === CHAT,
			order: index,
		})));
		this.panes.setWindowPinnedViewContainers(ViewContainerLocation.Sidebar, rail.map(({ id, pinned, order }) => ({
			id,
			pinned,
			order,
		})));
		this.panes.setWindowPinnedViewContainers(ViewContainerLocation.AuxiliaryBar, chat.map((id, index) => ({
			id,
			pinned: id === CHAT,
			order: index,
		})));
	}

	/** Prefere o estado da janela se já tiver o núcleo; senão o perfil; senão lista vazia (1ª vez). */
	private pickRailSeed(
		previous: Array<{ id: string; pinned?: boolean; visible?: boolean; order?: number }>,
		windowPins: Array<{ id: string; pinned?: boolean; visible?: boolean; order?: number }>,
		core: readonly string[],
	): Array<{ id: string; pinned?: boolean; visible?: boolean; order?: number }> {
		if (windowPins.some(item => core.includes(item.id))) {
			return windowPins;
		}
		if (previous.some(item => core.includes(item.id))) {
			return previous;
		}
		return [];
	}

	/** Insere um id do núcleo na posição relativa da lista RAIL, antes dos extras. */
	private coreInsertIndex(ordered: readonly string[], id: string, core: readonly string[]): number {
		const want = core.indexOf(id);
		const firstExtra = ordered.findIndex(item => !core.includes(item));
		const coreEnd = firstExtra === -1 ? ordered.length : firstExtra;
		let pos = 0;
		for (let i = 0; i < coreEnd; i++) {
			if (core.indexOf(ordered[i]) < want) {
				pos = i + 1;
			}
		}
		return pos;
	}

	private readPins(key: string): Array<{ id: string; pinned?: boolean; visible?: boolean; order?: number }> {
		const raw = this.storage.get(key, StorageScope.PROFILE)
			?? this.storage.get(key, StorageScope.WORKSPACE)
			?? '[]';
		try {
			const parsed = JSON.parse(raw);
			return Array.isArray(parsed) ? parsed : [];
		} catch {
			return [];
		}
	}

	private storePins(key: string, value: readonly { id: string; pinned: boolean; visible: boolean; order: number }[]): void {
		const text = JSON.stringify(value);
		this.storage.store(key, text, StorageScope.PROFILE, StorageTarget.USER);
		this.storage.store(key, text, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	private async closeWelcome(): Promise<void> {
		const open = this.editors.visibleEditorPanes
			.filter(pane => pane.input?.typeId === gettingStartedInputTypeId)
			.map(pane => ({ editor: pane.input, groupId: pane.group.id }));
		if (open.length) {
			await this.editors.closeEditors(open);
		}
	}
}

registerWorkbenchContribution2(WorkspaceAgentShellContribution.ID, WorkspaceAgentShellContribution, WorkbenchPhase.BlockRestore);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workspaceAgent.openChanges',
			title: localize2('openChanges', 'Open Changes'),
			icon: Codicon.diff,
			f1: false,
			menu: [{
				id: MenuId.EditorTitle,
				group: 'navigation',
				order: 2,
			}, {
				id: MenuId.EmptyEditorGroup,
				group: 'navigation',
				order: 2,
			}],
		});
	}

	run(accessor: ServicesAccessor): void {
		void accessor.get(ICommandService).executeCommand('workbench.view.scm');
	}
});

