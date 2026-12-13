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
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../services/panecomposite/browser/panecomposite.js';
import { IStatusbarService } from '../../../services/statusbar/browser/statusbar.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';

const FILES = 'workbench.view.explorer';
const SCM = 'workbench.view.scm';
const VIEWER = 'workbench.view.extension.wa-visualizador';
const TERMINAL = 'terminal';
const PROBLEMS = 'workbench.panel.markers';
const CHAT = 'workbench.view.extension.wa-chat';
const RAIL = [
	FILES,
	VIEWER,
	SCM,
	TERMINAL,
	'workbench.view.extension.wa-logs',
	'workbench.view.extension.wa-extensoes',
	'workbench.view.extension.wa-configuracoes',
];
/** Painéis da faixa que trazem o próprio título dentro da página, como no desenho. */
const UNTITLED = new Set(RAIL.filter(id => id.startsWith('workbench.view.extension.wa-')));
/** Arquivos mostra só a árvore. */
const FILES_HIDDEN_VIEWS = ['outline', 'timeline'];
/** A barra azul do desenho tem checkout, problemas, linha, recuo, codificação, fim de linha e linguagem. */
const STATUS_HIDDEN = ['status.host', 'chat.statusBarEntry', 'status.windowZoom', 'status.notifications'];
/** O Visualizador esconde a barra lateral, e a faixa apaga o ícone do painel fechado. */
const VIEWER_ICON = '.part.activitybar .action-item:has(> .action-label.codicon-preview)';
const ZOOM_KEY = 'workspaceAgent.windowZoomTenths';
const ZOOM_BASE_KEY = 'workspaceAgent.windowBase';
const ACTIVITY_PINS = 'workbench.activity.pinnedViewlets2';
const AUXILIARY_PINS = 'workbench.auxiliarybar.pinnedPanels';

/**
 * A faixa e as duas metades de `docs/design/editor.html`.
 * O chat fica na barra auxiliar. A outra metade mostra um painel inteiro por vez.
 * Arquivos e Source Control não dividem a metade com o editor: abrir um arquivo leva ao Visualizador.
 */
export class WorkspaceAgentShellContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.workspaceAgentShell';

	private ready = false;

	constructor(
		@IExtensionService extensionService: IExtensionService,
		@IPaneCompositePartService private readonly panes: IPaneCompositePartService,
		@IViewDescriptorService private readonly views: IViewDescriptorService,
		@IWorkbenchLayoutService private readonly layout: IWorkbenchLayoutService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IEditorService private readonly editors: IEditorService,
		@IStorageService private readonly storage: IStorageService,
		@IStatusbarService private readonly statusbar: IStatusbarService,
	) {
		super();
		const style = createStyleSheet();
		style.textContent = [
			'.monaco-workbench .part.auxiliarybar > .title { display: none; }',
			'.monaco-workbench .part.sidebar.wa-untitled > .title { display: none; }',
		].join('\n');
		this._register({ dispose: () => style.remove() });
		this._register(this.panes.onDidPaneCompositeOpen(event => this.onOpen(event.composite.getId(), event.viewContainerLocation)));
		this._register(this.editors.onWillOpenEditor(event => {
			if (this.ready && event.editor.typeId !== gettingStartedInputTypeId) {
				this.showViewer();
			}
		}));
		this._register(this.layout.onDidChangePartVisibility(event => {
			if (event.partId === Parts.AUXILIARYBAR_PART && !event.visible) {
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
		// Os layouts nomeados devolvem a faixa ao perfil depois de restaurar. A faixa escreve de novo
		// quando esse passo já passou, senão a lista volta a ter Busca, Controle de código e Depuração.
		void Promise.all([
			this.layout.whenRestored,
			extensionService.whenInstalledExtensionsRegistered(),
		]).then(() => {
			setTimeout(() => this.arrange(), 0);
			setTimeout(() => this.arrange(), 300);
		});
	}

	private arrange(): void {
		void this.configuration.updateValue('workbench.experimental.modernUI', false);
		void this.configuration.updateValue('workbench.startupEditor', 'none');
		void this.configuration.updateValue('workbench.welcomePage.experimentalOnboarding', false);
		void this.configuration.updateValue('chat.agentsControl.enabled', 'hidden');

		const terminal = this.views.getViewContainerById(TERMINAL);
		if (terminal && this.views.getViewContainerLocation(terminal) !== ViewContainerLocation.Sidebar) {
			this.views.moveViewContainerToLocation(terminal, ViewContainerLocation.Sidebar, 3, 'workspace-agent');
		}

		this.layout.setPartHidden(true, Parts.CHAT_PART);
		this.layout.setPartHidden(true, Parts.PANEL_PART);
		this.layout.setPartHidden(false, Parts.AUXILIARYBAR_PART);
		for (const id of RAIL) {
			const container = this.views.getViewContainerById(id);
			if (container && this.views.getViewContainerLocation(container) !== ViewContainerLocation.Sidebar) {
				this.views.moveViewContainerToLocation(container, ViewContainerLocation.Sidebar, undefined, 'workspace-agent');
			}
		}
		this.pinRail();
		this.trimFiles();
		this.trimStatus();

		void this.panes.openPaneComposite(CHAT, ViewContainerLocation.AuxiliaryBar, false);
		void this.panes.openPaneComposite(FILES, ViewContainerLocation.Sidebar, false);
		this.showPane(FILES);
		void this.closeWelcome();
		this.ready = true;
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
		if (location !== ViewContainerLocation.Sidebar || !RAIL.includes(id)) {
			return;
		}
		this.showPane(id);
	}

	/** O Visualizador mostra só o editor. Os outros painéis mostram só a barra lateral. */
	private showPane(id: string): void {
		const viewer = id === VIEWER;
		this.layout.setPartHidden(true, Parts.PANEL_PART);
		this.layout.setPartHidden(false, Parts.AUXILIARYBAR_PART);
		this.layout.setPartHidden(!viewer, Parts.EDITOR_PART);
		this.layout.setPartHidden(viewer, Parts.SIDEBAR_PART);
		this.markViewer(viewer);
		this.balance();
	}

	private showViewer(): void {
		if (this.layout.isVisible(Parts.EDITOR_PART, mainWindow) && !this.layout.isVisible(Parts.SIDEBAR_PART)) {
			return;
		}
		void this.panes.openPaneComposite(VIEWER, ViewContainerLocation.Sidebar, false);
	}

	/** O chat fica com metade. A barra lateral ou o editor, o que estiver na tela, fica com a outra. */
	private balance(): void {
		const sideOn = this.layout.isVisible(Parts.SIDEBAR_PART);
		const editorOn = this.layout.isVisible(Parts.EDITOR_PART, mainWindow);
		const side = this.layout.getSize(Parts.SIDEBAR_PART);
		const editor = this.layout.getSize(Parts.EDITOR_PART);
		const auxiliary = this.layout.getSize(Parts.AUXILIARYBAR_PART);
		const sum = auxiliary.width + (sideOn ? side.width : 0) + (editorOn ? editor.width : 0);
		if (sum <= 0) {
			return;
		}
		const half = Math.max(280, Math.round(sum / 2));
		this.layout.setSize(Parts.AUXILIARYBAR_PART, { width: half, height: auxiliary.height });
		if (sideOn && !editorOn) {
			this.layout.setSize(Parts.SIDEBAR_PART, { width: sum - half, height: side.height });
		}
	}

	/**
	 * A faixa desenha os itens na ordem da lista gravada, não no campo `order`.
	 * O perfil fica igual à janela: sem um layout nomeado, a faixa lê o perfil.
	 */
	private pinRail(): void {
		const sidebar = this.views.getViewContainersByLocation(ViewContainerLocation.Sidebar).map(container => container.id);
		const auxiliary = this.views.getViewContainersByLocation(ViewContainerLocation.AuxiliaryBar).map(container => container.id);
		const rail = [
			...RAIL.filter(id => sidebar.includes(id)),
			...sidebar.filter(id => !RAIL.includes(id)),
		];
		const chat = [
			...auxiliary.filter(id => id === CHAT),
			...auxiliary.filter(id => id !== CHAT),
		];
		this.storePins(ACTIVITY_PINS, rail.map((id, index) => ({
			id,
			pinned: RAIL.includes(id),
			visible: RAIL.includes(id),
			order: RAIL.includes(id) ? RAIL.indexOf(id) : index,
		})));
		this.storePins(AUXILIARY_PINS, chat.map((id, index) => ({
			id,
			pinned: id === CHAT,
			visible: id === CHAT,
			order: index,
		})));
		this.panes.setWindowPinnedViewContainers(ViewContainerLocation.Sidebar, rail.map((id, index) => ({
			id,
			pinned: RAIL.includes(id),
			order: RAIL.includes(id) ? RAIL.indexOf(id) : index,
		})));
		this.panes.setWindowPinnedViewContainers(ViewContainerLocation.AuxiliaryBar, chat.map((id, index) => ({
			id,
			pinned: id === CHAT,
			order: index,
		})));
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

registerWorkbenchContribution2(WorkspaceAgentShellContribution.ID, WorkspaceAgentShellContribution, WorkbenchPhase.AfterRestored);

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

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workspaceAgent.applyZoom',
			title: localize2('applyZoom', 'Tamanho da janela'),
			f1: false,
		});
	}

	run(accessor: ServicesAccessor, key?: string): void {
		const storage = accessor.get(IStorageService);
		const direction = key === '-' || key === '0' || key === '+' ? key : '+';
		let tenths = storage.getNumber(ZOOM_KEY, StorageScope.PROFILE, 10);
		const raw = storage.get(ZOOM_BASE_KEY, StorageScope.PROFILE);
		let base: { width: number; height: number };
		try {
			const parsed = JSON.parse(raw || '');
			base = parsed && parsed.width > 0 && parsed.height > 0
				? parsed
				: { width: mainWindow.outerWidth, height: mainWindow.outerHeight };
		} catch {
			base = { width: mainWindow.outerWidth, height: mainWindow.outerHeight };
		}
		if (!raw) {
			storage.store(ZOOM_BASE_KEY, JSON.stringify(base), StorageScope.PROFILE, StorageTarget.USER);
		}
		if (direction === '0') {
			tenths = 10;
		} else if (direction === '-') {
			tenths = Math.max(5, tenths - 1);
		} else {
			tenths = Math.min(20, tenths + 1);
		}
		const factor = tenths / 10;
		mainWindow.resizeTo(Math.round(base.width * factor), Math.round(base.height * factor));
		storage.store(ZOOM_KEY, tenths, StorageScope.PROFILE, StorageTarget.USER);
	}
});
