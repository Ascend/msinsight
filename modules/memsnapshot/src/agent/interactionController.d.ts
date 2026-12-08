export type BottomDrawerTab = 'sliceDetail' | 'systemView';
export type SystemTableView = 'blocks' | 'events';
export interface BottomDrawerController {
    observe: () => { open: boolean; tab: BottomDrawerTab };
    setOpen: (open: boolean) => void;
    selectTab: (tab: BottomDrawerTab) => void;
}
