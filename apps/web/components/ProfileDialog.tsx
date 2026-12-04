"use client";

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import type { AppUser } from "@dividend-radar/contracts";
import { ConfirmDialog } from "./ConfirmDialog";
import { Modal } from "./Modal";
import styles from "./ProfileDialog.module.css";

export interface ProfileInput {
  displayName: string | null;
  avatar?: string | null;
}

interface ProfileDialogProps {
  user: AppUser;
  onSave: (input: ProfileInput) => Promise<void>;
  onClose: () => void;
}

interface SelectedImage {
  url: string;
  width: number;
  height: number;
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 40_000_000;
const OUTPUT_SIZE = 256;

export function ProfileDialog({ user, onSave, onClose }: ProfileDialogProps) {
  const [name, setName] = useState(user.displayName ?? "");
  const [image, setImage] = useState<SelectedImage | null>(null);
  const [avatarRemoved, setAvatarRemoved] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [positionX, setPositionX] = useState(50);
  const [positionY, setPositionY] = useState(50);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const imageRef = useRef<HTMLImageElement>(null);
  const loadSequence = useRef(0);
  const initialName = user.displayName ?? "";
  const dirty = name.trim() !== initialName || image !== null || (avatarRemoved && Boolean(user.avatar));

  useEffect(() => () => { loadSequence.current += 1; }, []);
  useEffect(() => () => { if (image) URL.revokeObjectURL(image.url); }, [image]);

  const selectImage = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const sequence = ++loadSequence.current;
    setError(null);
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setIsLoading(false);
      setError("请选择 JPG、PNG 或 WebP 图片。");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setIsLoading(false);
      setError("图片不能超过 5 MB。");
      return;
    }
    setIsLoading(true);
    const url = URL.createObjectURL(file);
    const selected = new Image();
    selected.onload = () => {
      if (sequence !== loadSequence.current) {
        URL.revokeObjectURL(url);
        return;
      }
      setIsLoading(false);
      if (!selected.naturalWidth || !selected.naturalHeight || selected.naturalWidth * selected.naturalHeight > MAX_IMAGE_PIXELS) {
        URL.revokeObjectURL(url);
        setError("图片尺寸过大，请选择像素较少的图片。");
        return;
      }
      setImage({ url, width: selected.naturalWidth, height: selected.naturalHeight });
      setAvatarRemoved(false);
      setZoom(1);
      setPositionX(50);
      setPositionY(50);
    };
    selected.onerror = () => {
      URL.revokeObjectURL(url);
      if (sequence !== loadSequence.current) return;
      setIsLoading(false);
      setError("无法读取图片，请重新选择。");
    };
    selected.src = url;
  };

  const close = () => {
    if (isSaving || isLoading) return;
    if (dirty) setConfirmClose(true);
    else onClose();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving || isLoading) return;
    setError(null);
    setIsSaving(true);
    try {
      const input: ProfileInput = { displayName: name.trim() || null };
      if (image) {
        const canvas = document.createElement("canvas");
        canvas.width = OUTPUT_SIZE;
        canvas.height = OUTPUT_SIZE;
        const context = canvas.getContext("2d");
        const element = imageRef.current;
        if (!context || !element || !element.complete || !element.naturalWidth) throw new Error("图片还未加载完成，请稍后再试。");
        const scale = OUTPUT_SIZE / Math.min(image.width, image.height) * zoom;
        const width = image.width * scale;
        const height = image.height * scale;
        context.drawImage(element, (OUTPUT_SIZE - width) * positionX / 100, (OUTPUT_SIZE - height) * positionY / 100, width, height);
        const result = canvas.toDataURL("image/webp", 0.9);
        if (!result.startsWith("data:image/webp;base64,")) throw new Error("当前浏览器无法处理头像，请换用支持 WebP 的浏览器。");
        if (atob(result.slice("data:image/webp;base64,".length)).length > 512 * 1024) {
          throw new Error("裁剪后的头像过大，请重新选择图片。");
        }
        input.avatar = result;
      } else if (avatarRemoved) {
        input.avatar = null;
      }
      await onSave(input);
      onClose();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "保存个人资料失败");
    } finally {
      setIsSaving(false);
    }
  };

  const fallback = Array.from(name.trim() || user.email || "账")[0].toUpperCase();
  const existingAvatar = avatarRemoved ? null : user.avatar;
  const imageStyle = image ? {
    width: `${image.width / Math.min(image.width, image.height) * zoom * 100}%`,
    height: `${image.height / Math.min(image.width, image.height) * zoom * 100}%`,
    left: `${positionX}%`,
    top: `${positionY}%`,
    transform: `translate(-${positionX}%, -${positionY}%)`,
  } : undefined;

  return (
    <>
      <Modal title="个人资料" titleId="profile-title" panelClassName={styles.panel} onClose={close} closeDisabled={isSaving || isLoading}>
        <form className="modal-form" onSubmit={handleSubmit}>
          <div className={styles.avatarSection}>
            <div className={styles.preview} role="img" aria-label="头像预览">
              {image ? <img ref={imageRef} src={image.url} style={imageStyle} alt="" />
                : existingAvatar ? <img src={existingAvatar} className={styles.existingAvatar} alt="" />
                  : <span>{fallback}</span>}
            </div>
            <div className={styles.avatarActions}>
              <label className={`outline-button ${styles.upload}`}>
                选择图片
                <input type="file" accept="image/jpeg,image/png,image/webp" onChange={selectImage} disabled={isSaving || isLoading} />
              </label>
              {(image || existingAvatar) && <button className="text-button" type="button" disabled={isSaving || isLoading}
                onClick={() => { setImage(null); setAvatarRemoved(true); setError(null); }}>移除头像</button>}
              <p className="field-hint">支持 JPG、PNG、WebP，最大 5 MB。</p>
            </div>
          </div>
          {image && <div className={styles.cropControls}>
            <label>缩放
              <input type="range" min="1" max="3" step="0.01" value={zoom} onChange={(event) => setZoom(Number(event.target.value))} disabled={isSaving} />
            </label>
            <label>水平位置
              <input type="range" min="0" max="100" value={positionX} onChange={(event) => setPositionX(Number(event.target.value))} disabled={isSaving} />
            </label>
            <label>垂直位置
              <input type="range" min="0" max="100" value={positionY} onChange={(event) => setPositionY(Number(event.target.value))} disabled={isSaving} />
            </label>
          </div>}
          <label>昵称
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="设置昵称" maxLength={32} disabled={isSaving} data-autofocus />
          </label>
          <div className={styles.email}><span>登录邮箱</span><strong>{user.email}</strong></div>
          {isLoading && <p className="field-hint" role="status">正在读取图片…</p>}
          {error && <p className="auth-error" role="alert">{error}</p>}
          <div className="modal-actions">
            <button className="outline-button" type="button" onClick={close} disabled={isSaving || isLoading}>取消</button>
            <button className="primary-button" type="submit" disabled={isSaving || isLoading || !dirty}>{isSaving ? "保存中…" : "保存资料"}</button>
          </div>
        </form>
      </Modal>
      {confirmClose && <ConfirmDialog title="放弃更改" titleId="discard-profile-title" description="个人资料有未保存的更改，确定放弃吗？"
        confirmLabel="放弃更改" onCancel={() => setConfirmClose(false)} onConfirm={onClose} />}
    </>
  );
}
