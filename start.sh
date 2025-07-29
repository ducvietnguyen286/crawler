#!/bin/bash

# Dừng và xóa các container cũ nếu chúng đang chạy để khởi động "sạch"
echo "--- Stopping and removing old containers... ---"
docker-compose down

# Build lại image từ Dockerfile để đảm bảo code được cập nhật
echo "--- Building Docker images... ---"
docker-compose build

# Khởi chạy toàn bộ hệ thống với 3 container worker ở chế độ nền
echo "--- Starting services with 3 workers... ---"
docker-compose up -d --scale worker=3

# Hiển thị trạng thái các container đang chạy để kiểm tra
echo "--- System is up and running. Current status: ---"
docker-compose ps