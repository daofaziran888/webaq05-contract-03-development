import { createRouter, createWebHistory } from 'vue-router'

import Overview from '@/views/Overview.vue'
import WorkbenchView from '@/views/WorkbenchView.vue'
import CirculationView from '@/views/CirculationView.vue'
import DeliveryReaderView from '@/views/DeliveryReaderView.vue'
import ResignArchiveView from '@/views/ResignArchiveView.vue'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'overview', component: Overview },
    { path: '/circulation', name: 'circulation', component: CirculationView },
    { path: '/delivery-reader', name: 'delivery-reader', component: DeliveryReaderView },
    { path: '/resign-archive', name: 'resign-archive', component: ResignArchiveView },
    { path: '/:moduleKey', name: 'module', component: WorkbenchView, props: true },
  ],
})

export default router
