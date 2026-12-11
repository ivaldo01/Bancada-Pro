const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bancada', {
  saveBudget: (id, items) => ipcRenderer.invoke('desk:saveBudget', id, items),
  refreshBudget: id => ipcRenderer.invoke('desk:refreshBudget', id),
  portalQr: id => ipcRenderer.invoke('desk:portalQr', id),
  portalDetails: id => ipcRenderer.invoke('desk:portalDetails', id),
  changePortal: (id, input) => ipcRenderer.invoke('desk:changePortal', id, input),
  dashboard: () => ipcRenderer.invoke('desk:dashboard'),
  list: () => ipcRenderer.invoke('desk:list'),
  whatsappHistory: id => ipcRenderer.invoke('desk:whatsappHistory', id),
  whatsappStatus: () => ipcRenderer.invoke('desk:whatsappStatus'),
  setWhatsAppConsent: (id, enabled) => ipcRenderer.invoke('desk:setWhatsAppConsent', id, enabled),
  addCustomer: input => ipcRenderer.invoke('desk:addCustomer', input),
  addDevice: input => ipcRenderer.invoke('desk:addDevice', input),
  addOrder: input => ipcRenderer.invoke('desk:addOrder', input),
  getOrder: id => ipcRenderer.invoke('desk:getOrder', id),
  updateSchedule: (id, input) => ipcRenderer.invoke('desk:updateSchedule', id, input),
  setStatus: (id, status, answers) => ipcRenderer.invoke('desk:setStatus', id, status, answers),
  saveReceipt: id => ipcRenderer.invoke('desk:saveReceipt', id),
  storageStatus: () => ipcRenderer.invoke('storage:status'),
});
