# Copyright (c) 2026 Yu Chen. All rights reserved.
# SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
"""LOOPMAP, SOLV3R and PI4: registration on every task, their shared transform helpers, and Pi4's output
conversion (camera-frame points, camera-to-world poses and a metric scale -> depth, w2c, intrinsics, points)."""

from __future__ import annotations

import argparse

import numpy as np
import pytest
import torch
from PIL import Image

from spatialarena import methods
from spatialarena.models import pi4 as pi4_model
from spatialarena.models import registry
from spatialarena.models import utils
from spatialarena.task_track_matrix import TASK_TRACK_MATRIX, runnable_tracks

NEW_METHODS = ("LOOPMAP", "SOLV3R", "PI4")


@pytest.mark.parametrize("name", NEW_METHODS)
def test_runs_on_the_rgb_track_of_every_task(name):
    spec = methods.resolve_method(name)
    assert registry.get_model(name).name == name
    for task in TASK_TRACK_MATRIX:
        assert runnable_tracks(task, spec) == ("rgb",), task


def test_intrinsics_are_recovered_from_camera_frame_points():
    height, width, focal_x, focal_y = 48, 64, 70.0, 55.0
    v, u = np.meshgrid(np.arange(height), np.arange(width), indexing="ij")
    depth = 1.0 + np.random.default_rng(0).random((height, width))
    x = (u - (width - 1) / 2) / focal_x * depth
    y = (v - (height - 1) / 2) / focal_y * depth
    points = np.stack([x, y, depth], axis=-1)[None]

    intrinsics = utils.intrinsics_from_camera_points(points)

    np.testing.assert_allclose(
        intrinsics[0], [[focal_x, 0,
                         (width - 1) / 2], [0, focal_y,
                                            (height - 1) / 2], [0, 0, 1]],
        rtol=1e-5)


def test_fixed_input_crop_transforms_match_the_patch_grid_crop(tmp_path):
    path = tmp_path / "frame.png"
    Image.new("RGB", (504, 378)).save(path)

    images = utils.load_patch_grid_tensor([str(path)], 16)
    [transform] = utils.patch_grid_crop_transforms([str(path)], 16)

    assert transform.model_wh == (images.shape[-1], images.shape[-2]) == (496,
                                                                          368)
    assert transform.crop == (4, 5, 4, 5)


def test_pure_resize_transforms_follow_exif_orientation(tmp_path):
    path = tmp_path / "rotated.jpg"
    exif = Image.Exif()
    exif[274] = 6  # Rotated 90 degrees: shown as 30 x 40.
    Image.new("RGB", (40, 30)).save(path, exif=exif)

    [plain] = utils.pure_resize_transforms([str(path)], (16, 16))
    [oriented] = utils.pure_resize_transforms([str(path)], (16, 16),
                                              exif_transpose=True)

    assert plain.source_wh == (40, 30) and oriented.source_wh == (30, 40)


def test_pi4_model_size_follows_its_loader():
    assert pi4_model.pi4_model_size(1024, 436, 512) == (512, 224)
    assert pi4_model.pi4_model_size(640, 480, 512) == (512, 384)


class _FakePi4(torch.nn.Module):
    """Returns fixed camera-frame points, poses and metric scale."""

    def __init__(self, local_points, c2w, scale):
        super().__init__()
        self.local_points, self.c2w, self.scale = local_points, c2w, scale

    def forward(self, images):
        assert images.shape[:3] == (1, 2, 3)
        frames, _, height, width = images.shape[1:]
        return {
            "local_points": self.local_points[None],
            "camera_poses": self.c2w[None],
            "metric_scale": torch.tensor([self.scale]),
            "confidence": torch.ones(1, frames, height, width),
        }


def test_pi4_applies_its_metric_scale_to_depth_poses_and_points():
    height, width, scale = 16, 32, 2.5
    v, u = torch.meshgrid(torch.arange(height),
                          torch.arange(width),
                          indexing="ij")
    depth = torch.full((height, width), 3.0)
    focal = 20.0
    local = torch.stack([(u - (width - 1) / 2) / focal * depth,
                         (v - (height - 1) / 2) / focal * depth, depth],
                        dim=-1)
    local_points = torch.stack([local, local])
    c2w = torch.eye(4).repeat(2, 1, 1)
    c2w[1, :3, 3] = torch.tensor([1.0, 0.0, 0.0])

    model = pi4_model.Pi4(argparse.Namespace(resolution=512))
    model.model = _FakePi4(local_points, c2w, scale)
    inputs = pi4_model.base.ModelInput(["a.png", "b.png"],
                                       torch.zeros(2, 3, height, width))
    prediction = model.forward(inputs)

    np.testing.assert_allclose(prediction.depth, 3.0 * scale)
    np.testing.assert_allclose(prediction.intrinsics[0][0, 0], focal, rtol=1e-5)
    # Camera 1 sits at x = 2.5 m (its translation times the scale); w2c holds -R^T t.
    np.testing.assert_allclose(prediction.extrinsics_w2c[1][:3, 3],
                               [-scale, 0, 0],
                               atol=1e-6)
    np.testing.assert_allclose(prediction.points[1],
                               local.numpy() * scale + [scale, 0, 0],
                               atol=1e-5)
    assert model.metric_scales == [scale]


def test_loopmap_slam_stride_follows_the_paper_patch_threshold():
    from spatialarena.models import loopmap as loopmap_model

    # 496x240 SLAM frames: 31 x 15 = 465 patches each.
    assert loopmap_model.slam_keyframe_stride(4_300, 465) == 1  # 2.0M patches
    assert loopmap_model.slam_keyframe_stride(4_302, 465) == 2
    assert loopmap_model.slam_keyframe_stride(18_846, 465) == 2


class _FakeReconstruction:

    def __init__(self, num_frames, height, width):
        self.camera_to_world = torch.eye(4).repeat(num_frames, 1, 1)
        self.camera_to_world[:, 0, 3] = torch.arange(num_frames) * 2.0
        self.intrinsics = torch.tensor([[10.0, 0, 4], [0, 10.0, 3],
                                        [0, 0, 1]]).repeat(num_frames, 1, 1)
        self.depth = torch.ones(num_frames, height, width)
        self.points = torch.zeros(num_frames, height, width, 3)
        self.refinement_steps = 3


class _FakeLoopMapper:
    """Stands in for loopmap.LoopMapper: one result per input frame."""

    def __init__(self):
        self.model = argparse.Namespace(memory_efficient_inference=None)
        self.frames_seen = []

    def loop(self, images, max_steps=None, **kwargs):
        del max_steps, kwargs
        self.frames_seen.append(images.shape[0])
        recon = _FakeReconstruction(images.shape[0], images.shape[-2],
                                    images.shape[-1])
        return argparse.Namespace(primary=recon,
                                  reconstructions={3: recon},
                                  stop_step=3,
                                  state=None)


def test_loopmap_slam_reconstructs_every_second_frame_and_interpolates(
        monkeypatch):
    loopmap = pytest.importorskip("loopmap")
    from loopmap import slam as loopmap_slam

    from spatialarena.models import loopmap as loopmap_model

    monkeypatch.setenv("BENCHMARK_TASK", "SLAM")
    monkeypatch.setattr(loopmap_model, "SLAM_SUBSAMPLE_ABOVE_PATCHES", 10)
    adapter = loopmap_model.LoopMap.__new__(loopmap_model.LoopMap)
    adapter.args = argparse.Namespace(max_steps=8)
    adapter.model = _FakeLoopMapper()
    adapter.memory_efficient_cls = loopmap.MemoryEfficientInference
    adapter.loopmap_slam = loopmap_slam
    adapter.steps, adapter.slam_strides = [], []
    images = torch.zeros(7, 3, 16, 32)  # 2 patches per frame: 14 > 10

    prediction = adapter.forward(argparse.Namespace(data=images))

    me = adapter.model.model.memory_efficient_inference
    assert (me.chunk_tokens, me.host_offload_above_patches) == (65_536,
                                                                1_000_000)
    assert adapter.model.frames_seen == [4]  # frames 0, 2, 4, 6
    assert prediction.extra["depth_frames"] == [0, 2, 4, 6]
    assert prediction.depth.shape[0] == 4
    assert prediction.extrinsics_w2c.shape[0] == 7
    # Keyframe k sits at x = 2k; frame 3 lies halfway between keyframes 1 and 2.
    c2w = np.linalg.inv(np.asarray(prediction.extrinsics_w2c, np.float64))
    np.testing.assert_allclose(c2w[:, 0, 3], [0, 1, 2, 3, 4, 5, 6], atol=1e-5)


def test_solv3r_streams_slam_sequences(monkeypatch):
    from spatialarena.models import solv3r as solv3r_model

    calls = {}

    def run_stream(model, frames, config, depth=False):
        calls.update(model=model,
                     frames=frames.shape[0],
                     config=config,
                     depth=depth)
        count = frames.shape[0]
        intrinsics = np.tile(np.array([[10.0, 0, 4], [0, 10.0, 3], [0, 0, 1]]),
                             (count, 1, 1))
        return argparse.Namespace(c2w=np.tile(np.eye(4), (count, 1, 1)),
                                  intrinsics=intrinsics,
                                  depth=np.ones((count, 6, 8)),
                                  depth_conf=np.ones((count, 6, 8)))

    monkeypatch.setenv("BENCHMARK_TASK", "SLAM")
    adapter = solv3r_model.Solv3R.__new__(solv3r_model.Solv3R)
    adapter.args = argparse.Namespace(stream_config="L8", calls=16)
    adapter.model = object()
    adapter.solv3r = {"run_stream": run_stream}
    adapter.streaming = False

    prediction = adapter.forward(
        argparse.Namespace(data=torch.zeros(9, 3, 6, 8)))

    assert calls == {
        "model": adapter.model,
        "frames": 9,
        "config": "L8",
        "depth": True
    }
    assert prediction.depth.shape == (9, 6, 8)
    assert prediction.points.shape == (9, 6, 8, 3)
    assert adapter.streaming


def test_pad_mixed_aspect_inputs_pads_only_mixed_ratios(tmp_path):
    """Mixed aspect ratios are padded to one square; matching ones are not."""
    from PIL import Image

    from spatialarena.models import utils

    wide = tmp_path / "wide.png"
    tall = tmp_path / "tall.png"
    wide2 = tmp_path / "wide2.png"
    Image.new("RGB", (300, 100), "red").save(wide)
    Image.new("RGB", (100, 300), "blue").save(tall)
    Image.new("RGB", (600, 200), "green").save(wide2)

    assert utils.pad_mixed_aspect_inputs([str(wide), str(wide2)],
                                         tmp_path / "same", 64) is None
    padded = utils.pad_mixed_aspect_inputs([str(wide), str(tall)],
                                           tmp_path / "mixed", 64)
    assert len(padded) == 2
    for path in padded:
        with Image.open(path) as image:
            assert image.size == (64, 64)
