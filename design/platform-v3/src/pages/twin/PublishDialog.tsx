import { useEffect } from 'react';
import { Button, Form, Input, Modal, Select, Space } from 'antd';
import { usePrototype } from '../../state';
import type { Scene } from '../../types';
import { DemoHint, StatusBadge } from '../../components/ui';

export function PublishDialog({ scene, open, onClose }: { scene?: Scene; open: boolean; onClose: () => void }) {
  const { state, publishScene, navigate, readonly } = usePrototype();
  const [form] = Form.useForm();
  useEffect(() => { if (open && scene) form.setFieldsValue({ name: `${scene.name}运行视图`, access: 'project', description: '' }); }, [open, scene?.id, form]);
  const missingAssets = scene?.entities.filter(entity => !state.assets.some(asset => asset.id === entity.assetId)).length || 0;
  const invalidBindings = scene?.bindings.filter(binding => !scene.entities.some(entity => entity.id === binding.entityId) || !state.devices.some(device => device.id === binding.deviceId && device.projectId === scene.projectId)).length || 0;
  const valid = Boolean(scene?.entities.length) && !missingAssets && !invalidBindings;
  return <Modal title="发布场景版本" open={open} forceRender width={630} onCancel={onClose} okText="发布演示版本" cancelText="取消" okButtonProps={{ disabled: readonly || !valid }} onOk={() => form.submit()}><Form form={form} layout="vertical" onFinish={values => { if (!scene || !valid) return; const id = publishScene(scene.id, values); if (id) { onClose(); navigate('live', { publicationId: id, projectId: scene.projectId }); } }}><div className="tw-publish-checks"><div><span>场景修订</span><strong>{scene?.name} / rev.{scene?.revision}</strong></div><div><span>场景对象</span><StatusBadge tone={scene?.entities.length ? 'success' : 'warning'} label={`${scene?.entities.length || 0} 个对象`} /></div><div><span>资源引用</span><StatusBadge tone={missingAssets ? 'danger' : 'success'} label={missingAssets ? `${missingAssets} 个资源缺失` : '引用完整（示例）'} /></div><div><span>设备绑定</span><StatusBadge tone={invalidBindings ? 'danger' : 'success'} label={invalidBindings ? `${invalidBindings} 条绑定失效` : `${scene?.bindings.length || 0} 条绑定`} /></div></div><Form.Item name="name" label="发布名称" rules={[{ required: true, whitespace: true, message: '请输入发布名称' }]}><Input maxLength={60} /></Form.Item><Form.Item name="access" label="访问范围"><Select options={[{ value: 'project', label: '项目成员可预览' }, { value: 'private', label: '私人预览（观察员不可访问）' }]} /></Form.Item><Form.Item name="description" label="版本说明"><Input.TextArea rows={3} maxLength={250} placeholder="记录本次场景、资源或绑定变更" /></Form.Item><DemoHint>发布会保存不可变的场景快照，后续修改草稿不会影响该快照；不生成真实线上地址。</DemoHint></Form></Modal>;
}
