# Copyright (c) 2026 Yu Chen. All rights reserved.
# SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
"""LoopMap (facebookresearch/loopmap): VGGT-Omega looped at test time.

LoopMap is VGGT-Omega looped at test time, so its input is built exactly
as for VGGT-Omega (vggt_omega.preprocess_vggt_omega), with the same
--spatial_policy choices: "legacy" pads the images to a
--image_load_resolution square on disk, keeping their aspect ratio, and loads
them with VGGT-Omega's own loader (--preprocess_mode, 16-pixel patches); the
"shared-*" policies use the benchmark's resize and restore depth and
intrinsics to each source image (depth-only; the benchmark configs set
shared-pad for LoopMap, as for VGGT-Omega). On the SLAM protocol's
fixed-size inputs the frames are only center-cropped to the patch grid. Cameras, depth and the depth-unprojected
points come from LoopMap's result. The loop stops adaptively (LoopMap's
latent-token rule, at most --max_steps passes); its primary result is
exported. LoopMap predicts no confidence.

On the SLAM track the paper's SLAM protocol (appendix M) applies, through
LoopMap's own code: the whole sequence runs with its memory-efficient
inference (global attention in chunks of 65,536 query tokens; image tokens
and latent state in host memory above 1M patches), and a sequence above 2.0M
patches (frames x 16-pixel patches per frame) is reconstructed on every
second frame with `loopmap.slam.run_keyframe_slam`, which interpolates the
skipped frames' cameras (rotation by slerp, translation and intrinsics
linearly). Depth and points then exist for the reconstructed frames only.
"""

from __future__ import annotations

import os

from spatialarena.models import base
from spatialarena.models import registry
from spatialarena.models import utils
from spatialarena.models import vggt_omega as omega_adapter

PATCH_SIZE = 16
# LoopMap's SLAM protocol (paper appendix M).
SLAM_CHUNK_TOKENS = 65_536
SLAM_HOST_OFFLOAD_ABOVE_PATCHES = 1_000_000
SLAM_SUBSAMPLE_ABOVE_PATCHES = 2_000_000
SLAM_SUBSAMPLE_STRIDE = 2


def slam_keyframe_stride(num_frames: int, patches_per_frame: int) -> int:
    """Returns the protocol's frame stride: 2 above 2.0M patches, else 1."""
    if num_frames * patches_per_frame > SLAM_SUBSAMPLE_ABOVE_PATCHES:
        return SLAM_SUBSAMPLE_STRIDE
    return 1


def load_vggt_omega_loader():
    """Returns VGGT-Omega's `load_and_preprocess_images`.

    Loaded from VGGT-Omega's code (VGGT_OMEGA_CODE_PATH, else
    $METHOD_CODE_ROOT/vggt-omega) as a single module: it needs only NumPy,
    PyTorch, Pillow and torchvision, which LoopMap's environment has.
    """
    # pylint: disable=import-outside-toplevel
    import importlib.util
    import pathlib

    code = os.environ.get("VGGT_OMEGA_CODE_PATH") or base.expand_code_root(
        "$METHOD_CODE_ROOT/vggt-omega")
    path = pathlib.Path(code) / "vggt_omega" / "utils" / "load_fn.py"
    if not path.is_file():
        raise FileNotFoundError(f"VGGT-Omega loader not found: {path}")
    spec = importlib.util.spec_from_file_location("vggt_omega_load_fn", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.load_and_preprocess_images


@registry.register_model
class LoopMap(base.BaseModel):
    """LoopMap."""

    name = "LOOPMAP"
    description = "Run LoopMap benchmark adapter."
    code_path_env = "LOOPMAP_CODE_PATH"
    code_packages = ("loopmap",)
    ckpt_env = "LOOPMAP_CKPT_PATH"
    ckpt_default = "facebook/loopmap"
    resolution_help = "Model resolution, as for VGGT-Omega."
    default_resolution = 512
    default_image_load_resolution = 512
    spatial_policies = ("legacy", *omega_adapter.SHARED_POLICIES)
    batch_size_from_env = True
    requires_cuda = True

    @classmethod
    def add_arguments(cls, parser):
        parser.add_argument(
            "--max_steps",
            type=int,
            default=int(os.environ.get("LOOPMAP_MAX_STEPS", 32)),
            help=("Most loop passes; the adaptive rule usually stops earlier "
                  "(default: $LOOPMAP_MAX_STEPS, else 32)."))
        parser.add_argument(
            "--memory_efficient_above",
            type=int,
            default=500,
            help=("Run LoopMap's MemoryEfficientInference from this many "
                  "views on (0: never)."))
        # VGGT-Omega's preprocessing options (vggt_omega.py).
        parser.add_argument(
            "--internal_resolution",
            type=int,
            default=0,
            help="Model resolution (0: nearest patch-compatible size).")
        parser.add_argument("--patch_size",
                            type=int,
                            default=PATCH_SIZE,
                            help="Patch size of the network.")
        parser.add_argument("--preprocess_mode",
                            choices=("balanced", "max_size"),
                            default="balanced",
                            help="Mode of VGGT-Omega's own image loader.")

    def __init__(self, args):
        super().__init__(args)
        self.internal_resolution = omega_adapter.resolve_internal_resolution(
            args)
        self.omega_loader = None
        self.memory_efficient_cls = None
        self.loopmap_slam = None
        self.steps = []
        self.slam_strides = []

    def load(self, device):
        # pylint: disable=import-outside-toplevel
        import loopmap
        from loopmap import slam as loopmap_slam

        self.omega_loader = load_vggt_omega_loader()
        self.memory_efficient_cls = loopmap.MemoryEfficientInference
        self.loopmap_slam = loopmap_slam
        return loopmap.LoopMapper.from_pretrained(self.args.ckpt_path,
                                                  device=device)

    def preprocess(self, image_paths, batch_index=None):
        suffix = ""
        if batch_index is not None:
            suffix = f"_batch_{batch_index:04d}"
        data, transforms = omega_adapter.preprocess_vggt_omega(
            image_paths,
            args=self.args,
            device=self.device,
            load_and_preprocess_images=self.omega_loader,
            internal_resolution=self.internal_resolution,
            batch_suffix=suffix,
        )
        images = data["images"]
        utils.record_model_input(images.shape[-1], images.shape[-2])
        scratch_dirs = []
        if data["resized_dir"] is not None:
            scratch_dirs.append(data["resized_dir"])
        return base.ModelInput(image_paths=image_paths,
                               data=images,
                               transforms=transforms,
                               batch_index=batch_index,
                               scratch_dirs=scratch_dirs)

    def forward(self, inputs):
        images = inputs.data
        if os.environ.get("BENCHMARK_TASK") == "SLAM":
            return self._forward_slam(images)
        threshold = self.args.memory_efficient_above
        self.model.model.memory_efficient_inference = (
            self.memory_efficient_cls()
            if threshold > 0 and images.shape[0] >= threshold else None)
        result = self.model.loop(images, max_steps=self.args.max_steps).primary
        self.steps.append(int(result.refinement_steps))
        c2w = utils.as_numpy(result.camera_to_world).astype("float32")
        intrinsics = utils.as_numpy(result.intrinsics).astype("float32")
        return base.Prediction(
            depth=utils.as_numpy(result.depth).astype("float32"),
            extrinsics_w2c=utils.c2w_to_w2c(c2w),
            intrinsics=intrinsics,
            points=utils.as_numpy(result.points).astype("float32"),
            colors=utils.colors_from_torch_images(images),
        )

    def _forward_slam(self, images):
        """Runs the paper's SLAM protocol (module docstring) on a sequence."""
        num_frames = images.shape[0]
        patches = (images.shape[-2] // PATCH_SIZE) * (images.shape[-1] //
                                                      PATCH_SIZE)
        self.model.model.memory_efficient_inference = self.memory_efficient_cls(
            chunk_tokens=SLAM_CHUNK_TOKENS,
            host_offload_above_patches=SLAM_HOST_OFFLOAD_ABOVE_PATCHES)
        stride = slam_keyframe_stride(num_frames, patches)
        self.slam_strides.append(stride)
        if stride == 1:
            result = self.model.loop(images,
                                     max_steps=self.args.max_steps).primary
            self.steps.append(int(result.refinement_steps))
            c2w = utils.as_numpy(result.camera_to_world).astype("float32")
            return base.Prediction(
                depth=utils.as_numpy(result.depth).astype("float32"),
                extrinsics_w2c=utils.c2w_to_w2c(c2w),
                intrinsics=utils.as_numpy(result.intrinsics).astype("float32"),
                points=utils.as_numpy(result.points).astype("float32"),
                colors=utils.colors_from_torch_images(images),
            )
        keyframes = self.loopmap_slam.keyframe_positions(num_frames, stride)
        keyframe_images = images[keyframes]
        slam = self.loopmap_slam.run_keyframe_slam(
            self.model,
            keyframe_images,
            keyframes,
            num_frames,
            max_steps=self.args.max_steps)
        primary = slam.loop.reconstructions[slam.trajectory_step]
        self.steps.append(int(primary.refinement_steps))
        c2w = slam.camera_to_world.astype("float32")
        return base.Prediction(
            depth=utils.as_numpy(primary.depth).astype("float32"),
            extrinsics_w2c=utils.c2w_to_w2c(c2w),
            intrinsics=slam.intrinsics.astype("float32"),
            points=utils.as_numpy(primary.points).astype("float32"),
            colors=utils.colors_from_torch_images(keyframe_images),
            extra={"depth_frames": [int(index) for index in keyframes]},
        )

    def metrics_extra(self, depth_only, images_per_run=None):
        extra = super().metrics_extra(depth_only, images_per_run)
        extra["patch_size"] = self.args.patch_size
        extra["preprocess_mode"] = self.args.preprocess_mode
        extra["image_load_resolution"] = self.args.image_load_resolution
        extra["internal_resolution"] = self.internal_resolution
        extra["resized_input"] = True
        extra["max_steps"] = self.args.max_steps
        extra["refinement_steps"] = self.steps
        if self.slam_strides:
            extra["slam_protocol"] = {
                "memory_efficient_chunk_tokens": SLAM_CHUNK_TOKENS,
                "host_offload_above_patches": SLAM_HOST_OFFLOAD_ABOVE_PATCHES,
                "subsample_above_patches": SLAM_SUBSAMPLE_ABOVE_PATCHES,
                "frame_strides": self.slam_strides,
            }
        return extra
