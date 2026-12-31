// One picture of a page: shows the present one and replaces it by an upload.
import { useState, type ReactElement } from 'react';
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { uploadError } from '../popup-asset.ts';
import { AssetUpload, type UploadFieldProps } from './AssetUpload.tsx';
import {
  IMAGE_ACCEPT,
  imageAssetsUrl,
  imageError,
  imageRefusals,
  type ImagePurpose,
  type UploadedImage,
} from './image.ts';

const t = homeConfigTexts.image;
const PREVIEW_HEIGHT = 96;

export interface ImageFieldProps extends UploadFieldProps {
  readonly purpose: ImagePurpose;
  readonly value?: { readonly url: string; readonly sha256?: string } | undefined;
  /** Only after a successful upload; a banner keeps `url`, an icon `url` and `sha256`. */
  readonly onChange: (image: UploadedImage) => void;
}

export function ImageField({ purpose, value, onChange, ...field }: ImageFieldProps): ReactElement {
  const [broken, setBroken] = useState<string>();
  return (
    <AssetUpload<UploadedImage>
      {...field}
      url={imageAssetsUrl(purpose)}
      accept={IMAGE_ACCEPT[purpose]}
      hint={t.hints[purpose]}
      present={value !== undefined}
      check={(file) => imageError(purpose, file)}
      refusal={(cause) => uploadError(cause, imageRefusals(purpose))}
      onUploaded={onChange}
    >
      {value === undefined ? null : value.url === broken ? (
        <span>{t.broken}</span>
      ) : (
        <img
          src={value.url}
          alt={t.present}
          onError={() => setBroken(value.url)}
          style={{ maxWidth: '100%', maxHeight: PREVIEW_HEIGHT, objectFit: 'contain' }}
        />
      )}
    </AssetUpload>
  );
}
