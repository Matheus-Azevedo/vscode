/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKey, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { ViewContainerLocation } from '../../../common/views.js';
import { gettingStartedInputTypeId } from '../../welcomeGettingStarted/browser/gettingStartedInput.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../services/panecomposite/browser/panecomposite.js';
import { IViewDescriptorService } from '../../../common/views.js';

const FILES = 'workbench.view.explorer';
const TERMINAL = 'terminal';
const PROBLEMS = 'workbench.panel.markers';
const CHAT = 'workbench.view.extension.wa-chat';
const RAIL = [
	FILES,
	'workbench.view.extension.wa-worktree',
	TERMINAL,
	'workbench.view.extension.wa-logs',
	'workbench.view.extension.wa-extensoes',
	'workbench.view.extension.wa-configuracoes',
];
const TREE_WIDTH = 188;
/** A listagem de Arquivos está recolhida. Os outros painéis da faixa não usam isso. */
let filesTreeHidden = false;
/** Verdadeiro enquanto a listagem de Arquivos está na tela. O ícone da barra do editor lê isso. */
const FilesTreeVisible = new RawContextKey<boolean>('workspaceAgent.filesTreeVisible', true);
let toggleFilesTree: (() => void) | undefined;
const ACTIVITY_PINS = 'workbench.activity.pinnedViewlets2';
const AUXILIARY_PINS = 'workbench.auxiliarybar.pinnedPanels';

/**
 * A faixa e as duas metades de `docs/design/editor.html`.
 * O chat fica na barra auxiliar. A outra metade troca.
 */
export class WorkspaceAgentShellContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.workspaceAgentShell';

	constructor(
		@IExtensionService extensionService: IExtensionService,
		@IPaneCompositePartService private readonly panes: IPaneCompositePartService,
		@IViewDescriptorService private readonly views: IViewDescriptorService,
		@IWorkbenchLayoutService private readonly layout: IWorkbenchLayoutService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IEditorService private readonly editors: IEditorService,
		@IStorageService private readonly storage: IStorageService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		this.filesTreeVisible = FilesTreeVisible.bindTo(contextKeyService);
		toggleFilesTree = () => this.toggleFilesTree();
		this._register({ dispose: () => { toggleFilesTree = undefined; } });
		this._register(this.panes.onDidPaneCompositeOpen(event => this.onOpen(event.composite.getId(), event.viewContainerLocation)));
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

		const terminal = this.views.getViewContainerById(TERMINAL);
		if (terminal && this.views.getViewContainerLocation(terminal) !== ViewContainerLocation.Sidebar) {
			this.views.moveViewContainerToLocation(terminal, ViewContainerLocation.Sidebar, 2, 'workspace-agent');
		}

		this.layout.setPartHidden(true, Parts.CHAT_PART);
		this.layout.setPartHidden(true, Parts.PANEL_PART);
		this.layout.setPartHidden(false, Parts.AUXILIARYBAR_PART);
		this.layout.setPartHidden(filesTreeHidden, Parts.SIDEBAR_PART);
		this.layout.setPartHidden(false, Parts.EDITOR_PART);
		for (const id of RAIL) {
			const container = this.views.getViewContainerById(id);
			if (container && this.views.getViewContainerLocation(container) !== ViewContainerLocation.Sidebar) {
				this.views.moveViewContainerToLocation(container, ViewContainerLocation.Sidebar, undefined, 'workspace-agent');
			}
		}
		this.pinRail();

		void this.panes.openPaneComposite(CHAT, ViewContainerLocation.AuxiliaryBar, false);
		void this.panes.openPaneComposite(FILES, ViewContainerLocation.Sidebar, false);
		void this.closeWelcome();
		this.balance(true);
		this.filesTreeVisible.set(!filesTreeHidden);
	}

	private onOpen(id: string, location: ViewContainerLocation): void {
		if (location === ViewContainerLocation.AuxiliaryBar) {
			return;
		}
		if (location === ViewContainerLocation.Panel && id === PROBLEMS) {
			this.layout.setPartHidden(true, Parts.SIDEBAR_PART);
			this.layout.setPartHidden(true, Parts.EDITOR_PART);
			this.layout.setPartHidden(false, Parts.AUXILIARYBAR_PART);
			this.balance(false);
			return;
		}
		if (location !== ViewContainerLocation.Sidebar || !RAIL.includes(id)) {
			return;
		}
		const files = id === FILES;
		this.layout.setPartHidden(true, Parts.PANEL_PART);
		this.layout.setPartHidden(files && filesTreeHidden, Parts.SIDEBAR_PART);
		this.layout.setPartHidden(!files, Parts.EDITOR_PART);
		this.layout.setPartHidden(false, Parts.AUXILIARYBAR_PART);
		this.balance(files);
		this.filesTreeVisible.set(!filesTreeHidden);
	}

	private readonly filesTreeVisible: IContextKey<boolean>;

	/** Esconde a listagem de Arquivos e, no clique seguinte, devolve ela com a mesma largura. */
	private toggleFilesTree(): void {
		if (!this.layout.isVisible(Parts.EDITOR_PART, mainWindow)) {
			return;
		}
		const hide = this.layout.isVisible(Parts.SIDEBAR_PART);
		filesTreeHidden = hide;
		this.filesTreeVisible.set(!hide);
		this.layout.setPartHidden(hide, Parts.SIDEBAR_PART);
		if (!hide) {
			const side = this.layout.getSize(Parts.SIDEBAR_PART);
			this.layout.setSize(Parts.SIDEBAR_PART, { width: TREE_WIDTH, height: side.height });
			this.balance(true);
		}
	}

	private balance(files: boolean): void {
		const side = this.layout.getSize(Parts.SIDEBAR_PART);
		const editor = this.layout.getSize(Parts.EDITOR_PART);
		const auxiliary = this.layout.getSize(Parts.AUXILIARYBAR_PART);
		const sum = side.width + editor.width + auxiliary.width;
		if (sum <= 0) {
			return;
		}
		const half = Math.max(280, Math.round(sum / 2));
		this.layout.setSize(Parts.AUXILIARYBAR_PART, { width: half, height: auxiliary.height });
		if (!this.layout.isVisible(Parts.SIDEBAR_PART)) {
			return;
		}
		const tree = files ? TREE_WIDTH : Math.max(TREE_WIDTH, sum - half);
		this.layout.setSize(Parts.SIDEBAR_PART, { width: tree, height: side.height });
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
			id: 'workspaceAgent.toggleFilesTree',
			title: localize2('showFilesTree', 'Mostrar a listagem de arquivos'),
			icon: Codicon.layoutSidebarLeft,
			f1: false,
			toggled: {
				condition: FilesTreeVisible,
				icon: Codicon.layoutSidebarLeft,
				title: localize('hideFilesTree', 'Esconder a listagem de arquivos'),
			},
			menu: [{
				id: MenuId.EditorTitle,
				group: 'navigation',
				order: 1,
			}, {
				id: MenuId.EmptyEditorGroup,
				group: 'navigation',
				order: 1,
			}],
		});
	}

	run(): void {
		toggleFilesTree?.();
	}
});
