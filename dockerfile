# Use a slim Node.js base image
FROM node:20-slim

# Install cron and other necessary packages
# 'cron' is essential for scheduling.
RUN apt-get update && apt-get install -y \
    cron \
    nano \
    # Clean up to keep image size small
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Set the working directory inside the container
WORKDIR /app

# Copy package.json and install dependencies
# This is a key optimization: dependencies are installed first.
COPY package.json .
RUN npm install

# Copy the Node.js scripts and the crontab file
COPY sync.js .
COPY stock_check.js .
COPY crontab.txt .

# Add the crontab file to the cron system
RUN crontab crontab.txt 

# Create log directories and files
# These directories will hold the output logs.
RUN mkdir -p /var/log && touch /var/log/sync.log /var/log/check.log

# Ensure the log files are accessible
RUN chmod 644 /var/log/sync.log /var/log/check.log

# Command to run when the container starts:
# Starts cron daemon (-f) and tails logs in the foreground to keep the container running
CMD cron -f && tail -F /var/log/sync.log /var/log/check.log