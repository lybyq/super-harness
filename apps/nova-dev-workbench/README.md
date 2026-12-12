---
description: Desktop workbench and Hub service for specification, testing, review, and delivery evidence.
kind: package-readme
---

# Nova development workbench

English | [中文](README.zh.md)

## Summary

The workbench contributes a sidebar page to the rc.5 desktop. It reads and writes AI Hub role, scenario, and team configurations through the signed-in user. The Hub service records workflow progress, validates GitLab evidence, and dispatches the selected role through the existing Super Agent project workbench.

## Integration

See the [intranet guide](../../nova/dev-workflow/README.md) in the source repository. The standalone package exports the desktop Host, its Client, the Hub request handler, and the Super Agent bridge.
